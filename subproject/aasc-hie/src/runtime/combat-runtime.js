import { isReadOnly, withInputMode } from '../execution/input-guard.js';
import { FreezeAwareClock } from '../computation/combat/freeze-clock.js';
import { CombatStateTracker } from '../computation/combat/combat-state.js';
import { CombatStrategyRegistry } from '../computation/combat/strategy-registry.js';
import { CombatScriptError, resolveCombatProgram } from '../computation/combat/script-compiler.js';
import { CombatSensor } from '../recognition/combat-sensor.js';
import { checkDailyContext } from './daily-journal.js';

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const positiveLimit = (value, fallback) => Number.isSafeInteger(value) && value > 0 ? value : fallback;

// 入战需要连续独立帧，动作后的帧还必须晚于输入完成时间。相同时间戳允许用递增的序号区分。
function isFresh(packet, previous, minimum) {
  if (!Number.isFinite(packet?.capturedAt) || packet.capturedAt < minimum) return false;
  if (!previous) return true;
  if (packet === previous || packet.capturedAt < previous.capturedAt) return false;
  if (Number.isSafeInteger(previous.frameSeq)) {
    return Number.isSafeInteger(packet.frameSeq) && packet.frameSeq > previous.frameSeq;
  }
  return packet.capturedAt > previous.capturedAt;
}

/**
 * AASC 纯原生战斗运行时（零 ok-script 依赖）。
 * 统一串联新鲜帧采集、低开销 HUD 感知、三态入/脱战机、策略排轴、动作下发、结算核验与防卡键释放。
 */
export class CombatRuntime {
  constructor(options = {}) {
    if (!options.vision) throw new Error('VisionPipeline is required');
    if (!options.executor) throw new Error('CombatExecutor is required');
    this.vision = options.vision;
    this.executor = options.executor;
    this.sensor = options.sensor ?? new CombatSensor(options.vision);
    this.registry = options.registry ?? new CombatStrategyRegistry();
    this.supportsCombatScripts = typeof this.registry.createScript === 'function';
    this.customSensor = Boolean(options.sensor);
    this.foregroundPackage = options.foregroundPackage;
    this.boundProfile = options.boundProfile;
    this.running = false;
    this.traceRecorder = options.traceRecorder;
    this.now = options.now ?? (() => Date.now());
    this.sleep = options.sleep ?? defaultSleep;
  }

  /**
   * 执行一场受控战斗循环。
   * 只读只生成计划。真实执行在所有退出路径上释放按键，禁止多个循环争抢同一执行器。
   */
  async runBattle(combatProfile = this.boundProfile, goal = {}) {
    if (!combatProfile || (this.boundProfile && this.boundProfile !== combatProfile
      && (!this.boundProfile.id || this.boundProfile.id !== combatProfile.id
        || this.boundProfile.gameId !== combatProfile.gameId || this.boundProfile.platform !== combatProfile.platform))) {
      return { status: 'blocked', reason: 'combat-profile-mismatch' };
    }
    if (this.running) return { status: 'blocked', reason: 'combat-already-running' };
    const dryRun = isReadOnly() || this.executor.dryRun === true || (goal.dryRun ?? this.executor.dryRun) !== false;
    this.running = true;
    try {
      // 同一配置在不同入口可分别加载。执行始终使用创建映射器时绑定的那份，禁止运行时混用输入表。
      const profile = this.boundProfile ?? combatProfile;
      if (goal.combatScript === undefined) return await withInputMode(dryRun, () => this.runLoop(profile, goal));
      if (!this.supportsCombatScripts) return { status: 'blocked', reason: 'combat-script-runtime-required' };
      const program = resolveCombatProgram(profile, goal.combatScript, goal.context);
      if (!dryRun) {
        const problem = checkDailyContext(profile, goal.context, this.now());
        if (problem) return { status: 'blocked', reason: problem };
        if (profile.packageName && goal.context.remainingMinutes <= 0) return { status: 'blocked', reason: 'cloud-time-exhausted' };
        if (profile.packageName && !this.foregroundPackage) return { status: 'blocked', reason: 'foreground-package-unverified' };
        const mapper = this.executor.mapper;
        if (mapper?.transportKind === 'android-adb' && typeof mapper.transport?.swipe !== 'function'
          && program.steps.some((step) => step.type === 'combat.hold_attack'
            || (step.type === 'combat.skill' && step.durationMs !== undefined))) {
          return { status: 'blocked', reason: 'combat-hold-unavailable' };
        }
        if (!this.customSensor && (!this.vision.ocrClient || typeof this.vision.readRoiOcr !== 'function')) {
          return { status: 'blocked', reason: 'combat-settlement-ocr-required' };
        }
      }
      // 脚本只在有敌人证据时出手，不沿用仅靠队伍 HUD 延续战斗的宽松判断。
      return await withInputMode(dryRun, () => this.runLoop({ ...profile, requireTargetEvidence: true }, goal, program));
    } catch (error) {
      if (error instanceof CombatScriptError) return { status: 'blocked', reason: error.message };
      throw error;
    } finally {
      this.running = false;
    }
  }

  async runLoop(combatProfile, goal, program) {
    const clock = new FreezeAwareClock({ now: this.now });
    const state = new CombatStateTracker({
      teamSize: combatProfile.teamSize ?? 4,
      enterStrictFrames: combatProfile.enterStrictFrames ?? 2,
      requireTargetEvidence: combatProfile.requireTargetEvidence,
      exitGraceMs: combatProfile.exitGraceMs ?? 1500,
      retargetSettleMs: combatProfile.retargetSettleMs ?? 250,
      switchCooldownMs: combatProfile.switchCooldownMs ?? 1000,
      roles: combatProfile.roles ?? [],
    });
    const strategy = program ? this.registry.createScript(program, combatProfile)
      : this.registry.create(combatProfile.strategy ?? 'rotation-dsl', combatProfile.strategyConfig ?? {});
    const timeoutMs = positiveLimit(goal.timeoutMs ?? combatProfile.defaultTimeoutMs, 180_000);
    const pollIntervalMs = Math.max(10, positiveLimit(combatProfile.pollIntervalMs, 60));
    const maxSteps = positiveLimit(goal.maxSteps, 2000);
    const dryRunSteps = positiveLimit(goal.maxDryRunSteps, 1);
    const dryRunFrames = positiveLimit(goal.maxDryRunFrames ?? combatProfile.maxDryRunFrames, 4);
    const frameLimit = positiveLimit(goal.maxFrames, Math.ceil(timeoutMs / pollIntervalMs) + 1);
    const maxFrames = isReadOnly() ? Math.min(dryRunFrames, frameLimit) : frameLimit;
    const deadline = this.now() + timeoutMs;
    const autoLock = combatProfile.autoLock !== false;
    const maxLockAttempts = positiveLimit(combatProfile.maxLockAttempts, maxSteps);
    let lockAttempts = 0;
    let nextLockAt = 0;

    const actions = [];
    let lastActionAt = this.now();
    let steps = 0;
    let frames = 0;
    let previous;
    const result = (status, reason) => ({
      status, reason, entered: state.entered, steps, frames, durationMs: clock.elapsed(), actions,
      ...(program ? { script: strategy.snapshot() } : {}),
    });

    try {
      while (this.now() < deadline && steps < maxSteps && frames < maxFrames) {
        if (goal.signal?.aborted) {
          return result('cancelled', 'aborted-by-signal');
        }
        const packet = await this.vision.captureFresh({
          minCapturedAt: lastActionAt,
          timeoutMs: Math.max(1, Math.min(5000, deadline - this.now())),
        });
        frames += 1;
        if (goal.signal?.aborted) return result('cancelled', 'aborted-by-signal');
        if (!isFresh(packet, previous, lastActionAt)) return result('aborted', 'stale-combat-frame');
        previous = packet;
        this.executor.mapper?.setScreenSize?.(packet.width, packet.height);

        if (packet.anomaly !== 'none') {
          await this.traceRecorder?.recordFrame?.('combat-anomaly', packet, { anomaly: packet.anomaly, scene: 'unknown' });
          return result('aborted', packet.anomaly);
        }

        const obs = await this.sensor.observe(packet, combatProfile);
        // 识别期间也可能取消或超时，不能把过期的决策发送到当前窗口。
        if (goal.signal?.aborted) return result('cancelled', 'aborted-by-signal');
        if (this.now() >= deadline) return result('stopped', 'combat-timeout');
        if (obs.settlement?.matched) {
          if (!state.entered) return result('uncertain', 'preexisting-settlement');
          const status = obs.settlement.outcome ?? (combatProfile.requireTargetEvidence ? 'uncertain' : 'completed');
          const reason = { completed: 'settlement-confirmed', failed: 'combat-failed', uncertain: 'settlement-unverified' };
          await this.traceRecorder?.recordFrame?.('combat-settlement', packet, {
            status, matched: status === 'completed', scene: status === 'uncertain' ? 'unknown' : 'game',
          });
          return { ...result(status, reason[status]), settlement: obs.settlement };
        }

        const phase = state.update(obs, clock);
        if (phase === 'OUT_OF_COMBAT' && state.entered) {
          return result('ended', state.endReason || 'out-of-combat');
        }
        const targetMissing = combatProfile.requireTargetEvidence && !obs.enemyPresent && !obs.targetLocked && !obs.bossPresent;
        if (phase !== 'IN_COMBAT' || targetMissing) {
          if (frames >= maxFrames) break;
          await this.sleep(pollIntervalMs);
          continue;
        }

        // 锁敌键是切换键。等待界面稳定并观察是否真正锁住，不能每帧反复按键。
        if (obs.targetLocked) lockAttempts = 0;
        const lockRequired = autoLock && !obs.targetLocked;
        const needLock = lockRequired && !strategy.observing;
        if (needLock && this.now() < nextLockAt) {
          await this.sleep(pollIntervalMs);
          continue;
        }
        if (needLock && lockAttempts >= maxLockAttempts) return result('uncertain', 'target-lock-unconfirmed');
        const plannedAction = needLock
          ? { type: 'combat.lock_target', ruleId: 'auto-lock' }
          : strategy.decide(obs, state, clock);

        // 等待时间、就绪或施放确认期间只继续采帧。空决策不占动作额度，更不能落到普攻。
        if (program && strategy.stopReason) return result('uncertain', strategy.stopReason);
        if (program && (!plannedAction || (lockRequired && !needLock))) {
          if (frames >= maxFrames) break;
          await this.sleep(pollIntervalMs);
          continue;
        }
        if (program && !isReadOnly() && combatProfile.packageName) {
          if (await this.foregroundPackage() !== combatProfile.packageName) {
            return result('aborted', 'foreground-package-mismatch');
          }
          // 前台查询也会花时间，期间可能已经收到取消请求。
          if (goal.signal?.aborted) return result('cancelled', 'aborted-by-signal');
          if (this.now() >= deadline) return result('stopped', 'combat-timeout');
        }
        const execRes = isReadOnly() ? { executed: false, dryRun: true } : await this.executor.execute(plannedAction);
        if (program && execRes.executed) strategy.onExecuted(plannedAction, obs, execRes.completedAt ?? this.now());
        if (program && !isReadOnly() && !execRes.executed) {
          if (!['action-rate-limited', 'lock-settle-cooldown'].includes(execRes.reason)) {
            return result('uncertain', 'combat-input-unconfirmed');
          }
          await this.sleep(pollIntervalMs);
          continue;
        }
        if (execRes.executed && plannedAction.type === 'combat.lock_target') {
          lockAttempts += 1;
          nextLockAt = (execRes.completedAt ?? this.now()) + state.retargetSettleMs;
        }
        if (execRes.executed && plannedAction.type === 'combat.ult') {
          // 释放终结技后开启保护窗口，避免演出遮挡 HUD 引发误判脱战
          state.forceCombatWindow(clock.now() + Number(combatProfile.ultForceWindowMs ?? 3000));
        }

        steps += 1;
        actions.push({ step: steps, frameSeq: packet.frameSeq, phase, action: plannedAction, execRes });
        await this.traceRecorder?.recordFrame?.(`combat-step-${steps}`, packet, { scene: 'game', step: steps, dryRun: isReadOnly() });

        if (execRes.executed && Number.isFinite(execRes.completedAt)) {
          lastActionAt = execRes.completedAt;
        }
        if (isReadOnly() && (program || steps >= dryRunSteps)) return result('dry-run-completed', 'dry-run-step-limit');
        if (steps >= maxSteps || frames >= maxFrames) break;
        await this.sleep(pollIntervalMs);
      }

      if (goal.signal?.aborted) return result('cancelled', 'aborted-by-signal');
      if (isReadOnly()) return result('dry-run-completed', 'dry-run-observation-limit');
      if (steps >= maxSteps) return result('stopped', 'max-steps-reached');
      return result('stopped', this.now() >= deadline ? 'combat-timeout' : 'max-frames-reached');
    } catch (error) {
      if (goal.signal?.aborted) return result('cancelled', 'aborted-by-signal');
      if (error.message === 'stale-frame-timeout') return result('aborted', 'stale-combat-frame');
      throw error;
    } finally {
      if (!isReadOnly()) await this.executor.releaseAll();
    }
  }
}
