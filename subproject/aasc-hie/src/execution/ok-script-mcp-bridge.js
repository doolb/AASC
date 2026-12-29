import { readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isReadOnly, withInputMode } from './input-guard.js';
import {
  approvedTaskFile, isRunId, OkScriptError, okScriptReason, withOkScriptSession,
} from './ok-script-mcp-client.js';
import { checkDailyContext, DailyJournal } from '../runtime/daily-journal.js';
import { unsafeScreen } from '../runtime/daily-vision.js';

const keyPattern = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/;
const validKey = (key) => typeof key === 'string' && keyPattern.test(key);
const terminal = new Set(['succeeded', 'failed', 'cancelled']);
const blocked = (reason) => ({ status: 'blocked', reason });
const uncertain = (reason, run) => ({ status: 'uncertain', reason, ...run });
const cancelled = (reason, run) => ({ status: 'cancelled', reason, ...run });
const bound = (v, min, max, fallback) => Number.isSafeInteger(v) ? Math.max(min, Math.min(v, max)) : fallback;
const pcConfig = new URL('../../data/combat/endfield/pc.profile.json', import.meta.url);

export function supportsOkScript(profile) {
  return profile?.gameId === 'endfield' && profile.platform === 'windows-vd'
    && ['endfield-pc-daily', 'endfield-pc-combat'].includes(profile.id)
    && !profile.cloudUrl && !profile.packageName;
}

function abortReason(scope) {
  return scope.timeout.aborted ? 'ok-script-timeout' : 'ok-script-cancelled';
}

async function confirmContext(profile, options, now) {
  const live = options.revalidate ? await options.revalidate() : options.context;
  const problem = checkDailyContext(profile, live, now());
  if (problem || live.account !== options.context.account || live.date !== options.context.date) {
    throw new OkScriptError(problem || 'session-identity-changed');
  }
}

// 任务成功只证明脚本正常返回。复用 PC 配置的结算区域，禁止仅凭“领取奖励”或旧结算页判胜。
async function readSettlement(vision, now, roi, before) {
  const minCapturedAt = now();
  const packet = await vision.captureFresh({ minCapturedAt, timeoutMs: 5000 });
  if (packet?.anomaly !== 'none' || !Number.isFinite(packet.capturedAt) || packet.capturedAt < minCapturedAt
    || (before && (packet === before || packet.capturedAt <= before.capturedAt
      || (before.frameSeq != null && packet.frameSeq <= before.frameSeq)))) {
    throw new OkScriptError('ok-script-stale-frame');
  }
  const { text } = await vision.readRoiOcr(packet, roi, { shortSide: 320, minScore: .85, bypassCache: true });
  if (typeof text !== 'string' || unsafeScreen.test(text)) throw new OkScriptError('ok-script-unsafe-frame');
  const success = /作战成功|挑战成功|作战胜利/.test(text);
  const failure = /失败|未成功|未完成|未通过|撤退/.test(text);
  return { packet, matched: success && !failure, priorResult: success || failure || /结算|领取奖励/.test(text) };
}

/** 外部脚本是用户本机另行准备的单场任务。路径和入口由可信宿主提供，日常目标不能指定工具名。 */
export class OkScriptMcpBridge {
  #connection;
  #files;
  #journal;
  #current = null;

  constructor({ projectDir, taskFiles = {}, pid, journalDir, vision, now = Date.now,
    rpcTimeoutMs, pollIntervalMs, stopTimeoutMs } = {}) {
    if (typeof projectDir !== 'string' || !isAbsolute(projectDir)) throw new Error('ok-script-project-required');
    this.#connection = { projectDir, pid, rpcTimeoutMs: bound(rpcTimeoutMs, 100, 30000, 5000) };
    this.#files = new Map(Object.entries(taskFiles));
    if ([...this.#files.keys()].some((key) => !validKey(key))) throw new Error('ok-script-invalid-task-key');
    this.#journal = journalDir ? new DailyJournal({ root: journalDir, now }) : null;
    this.now = now;
    this.vision = vision;
    this.pollIntervalMs = bound(pollIntervalMs, 50, 5000, 500);
    this.stopTimeoutMs = bound(stopTimeoutMs, 100, 30000, 5000);
  }

  get activeRunId() { return this.#current?.runId ?? null; }

  async #inspect(signal, work) {
    try { return await withOkScriptSession(this.#connection, signal, work); }
    catch (error) { return blocked(okScriptReason(error)); }
  }

  async listTasks({ signal } = {}) {
    return this.#inspect(signal, async (session) => ({
      status: 'ready', tasks: await session.list(), taskKeys: [...this.#files.keys()],
    }));
  }

  async getRunStatus(runId, { signal } = {}) {
    if (!isRunId(runId)) return blocked('ok-script-invalid-run');
    return this.#inspect(signal, async (session) => ({ status: 'observed', ...await session.status(runId) }));
  }

  // 不接受其他进程或重启前任务的取消请求。由原来的轮询循环向原会话发一次合作取消。
  async stopTask(runId, { dryRun } = {}) {
    if (!isRunId(runId) || this.#current?.runId !== runId) return blocked('ok-script-run-not-owned');
    if (dryRun !== false || isReadOnly()) return { status: 'dry-run', reason: 'would-stop-ok-script' };
    this.#current.cancel.abort();
    return { status: 'stopping', reason: 'ok-script-stop-requested', runId };
  }

  async runBattle(profile, options = {}, trace) {
    // 复制本次身份与动作，防止异步上下文提供者重复使用同一个可变对象掩盖换号。
    const snapshot = { ...options, context: { ...options.context } };
    return withInputMode(options.dryRun, () => this.#begin(profile, snapshot, trace));
  }

  async #begin(profile, options, trace) {
    if (!supportsOkScript(profile)) return blocked('ok-script-endfield-pc-only');
    if (!this.#files.has(options.taskKey)) return blocked('ok-script-task-not-approved');
    if (isReadOnly()) return { status: 'dry-run', reason: 'would-run-ok-script' };
    if (!this.#journal) return blocked('journal-required');
    if (!validKey(options.requestId)) return blocked('ok-script-request-id-required');
    if (options.signal?.aborted) return cancelled('ok-script-cancelled');
    if (this.#current) return blocked('ok-script-busy');
    const problem = checkDailyContext(profile, options.context, this.now());
    if (problem) return blocked(problem);

    // 同一桥接实例串行运行。跨实例和进程用独占票据阻止相同请求二次提交。
    const cancel = new AbortController();
    const timeout = AbortSignal.timeout(bound(options.timeoutMs, 100, 1800000, 180000));
    const signal = AbortSignal.any([cancel.signal, timeout, ...(options.signal ? [options.signal] : [])]);
    const scope = { cancel, timeout, signal, runId: null, reserved: false };
    this.#current = scope;
    try {
      const ticket = this.#journal.ticket(profile, options.context, 'ok-script-combat', options.requestId);
      const previous = await this.#journal.lookup(ticket);
      if (previous) return await this.#recover(previous, options.taskKey, signal);
      const file = await approvedTaskFile(this.#connection.projectDir, this.#files.get(options.taskKey));
      const vision = this.vision ?? options.vision;
      const roi = vision ? JSON.parse(await readFile(pcConfig, 'utf8')).sensors.settlementOcr.roi : null;
      return await withOkScriptSession(this.#connection, signal, async (session) => {
        const before = vision ? await readSettlement(vision, this.now, roi) : null;
        if (before?.priorResult) return blocked('ok-script-existing-settlement');
        await confirmContext(profile, options, this.now);
        if (signal.aborted) return cancelled(abortReason(scope));
        const record = await this.#journal.reserve(ticket, {});
        if (!record) return uncertain('ok-script-request-reserved');
        scope.reserved = true;
        return this.#execute(session, scope, file, { ticket, record, profile, options, trace, vision, roi, before });
      });
    } catch (error) {
      const reason = okScriptReason(error);
      if (scope.reserved) return uncertain(reason, scope.runId ? { runId: scope.runId } : undefined);
      return signal.aborted ? cancelled(abortReason(scope)) : blocked(reason);
    } finally {
      this.#current = null;
    }
  }

  async #recover(previous, taskKey, signal) {
    if (!isRunId(previous.runId)) return uncertain('ok-script-start-unconfirmed');
    if (previous.taskKey !== taskKey) return blocked('ok-script-request-conflict');
    if (previous.status === 'completed') {
      return { status: 'already-completed', reason: 'ok-script-request-completed', runId: previous.runId };
    }
    const observed = await this.getRunStatus(previous.runId, { signal });
    if (observed.status !== 'observed') return uncertain('ok-script-recovery-unavailable', { runId: previous.runId });
    return uncertain('ok-script-prior-request', { runId: previous.runId, state: observed.state });
  }

  async #execute(session, scope, file, task) {
    const { ticket, record, profile, options, trace, vision, roi, before } = task;
    const startedAt = this.now();
    let run;
    let saved;
    try {
      // 一旦进入提交阶段，失败也不能重新发送。启动响应中不含可靠运行标识时保留原来的 pending 票据。
      if (scope.signal.aborted) return cancelled(abortReason(scope));
      run = await session.start(file);
      scope.runId = run.runId;
      saved = { ...record, taskKey: options.taskKey, runId: run.runId };
      await this.#journal.finish(ticket, saved, 'uncertain');
      trace?.recordEvent?.('combat-external-start', { state: run.state, source: 'ok-script' });
      run = await this.#poll(session, run, scope.signal);
    } catch (error) {
      if (!run) return uncertain('ok-script-start-unconfirmed');
      const reason = scope.signal.aborted ? abortReason(scope) : okScriptReason(error, 'ok-script-observation-failed');
      if (terminal.has(run.state)) return uncertain(reason, run);
      return this.#stop(session, run, reason);
    } finally {
      scope.runId = null;
    }
    const summary = { ...run, durationMs: this.now() - startedAt };
    if (run.state === 'failed') return { status: 'failed', reason: 'ok-script-task-failed', ...summary };
    if (run.state === 'cancelled') return cancelled('ok-script-task-cancelled', summary);
    if (scope.signal.aborted) return uncertain(abortReason(scope), summary);
    if (!before) return uncertain('ok-script-settlement-unverified', summary);

    await confirmContext(profile, options, this.now);
    const after = await readSettlement(vision, this.now, roi, before.packet);
    if (!after.matched || scope.signal.aborted) return uncertain('ok-script-settlement-unverified', summary);
    // 仅允许有明确成功证据、且已配置严格遮罩的结算帧进入现有追踪流程。
    if (profile.screenshotExport?.strict) {
      await trace?.recordFrame?.('combat-settlement', after.packet, { matched: true, scene: 'game' });
    }
    await this.#journal.finish(ticket, saved, 'completed');
    return { status: 'completed', reason: 'settlement-confirmed', settlement: { matched: true }, ...summary };
  }

  async #poll(session, run, signal) {
    let current = run;
    while (!terminal.has(current.state)) {
      await delay(this.pollIntervalMs, undefined, { signal });
      current = await session.status(run.runId, signal);
    }
    return current;
  }

  async #stop(session, run, reason) {
    // 原始信号已取消时，仍要有一个独立的清理窗口。只停止本次启动回执对应的任务，不调用 exit_process。
    const cleanup = AbortSignal.timeout(this.stopTimeoutMs);
    try {
      const stopping = run.state === 'stopping' ? run : await session.stop(run.runId, cleanup);
      const last = await this.#poll(session, stopping, cleanup);
      if (last.state === 'cancelled') return cancelled(reason, last);
      if (last.state === 'failed') return { status: 'failed', reason: 'ok-script-task-failed', ...last };
      return uncertain('ok-script-completed-during-stop', last);
    } catch { return uncertain('ok-script-stop-unconfirmed', { runId: run.runId }); }
  }
}
