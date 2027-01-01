import { WuwaTask, wuwaKinds } from '../execution/wuwa-task.js';
import { NeteaseCloudAdTime } from './netease-cloud-ad-time.js';
import { NavigationGapQueue } from './navigation-gap-queue.js';
import { safeCode } from '../recognition/daily-evidence.js';
import { isReadOnly, withInputMode } from '../execution/input-guard.js';
import { checkDailyContext } from './daily-journal.js';
import { matchesEntityName } from './entity-locator.js';
import { locateButton, tapAndRead } from './daily-vision.js';
import { ProfileRegistry } from './profile-registry.js';
import { defaultPcCombat, resolveCombatHostProfile, resolveNativeCombatProfile } from './native-combat.js';
import { CombatScriptError, compileCombatScript } from '../computation/combat/script-compiler.js';

const handoff = (reason) => ({ status: 'handoff-ai', reason });
const blocked = (reason) => ({ status: 'blocked', reason });
const batchContext = Symbol('verified-batch-context');
const combatKinds = new Set(['run_combat', 'run_dungeon_combat']);
const operationKinds = new Map([
  ['craft_exact_count', 'craft'], ['proxy_battle', 'proxy_battle'], ['mia_kitchen', 'mia_kitchen'],
  ['quick_challenge', 'quick_challenge'], ['dig_commission', 'dig_commission'], ['restock', 'restock'],
]);
const safeToContinue = new Set(['ready', 'already-claimed', 'already-completed', 'completed', 'skipped',
  'nothing-to-claim', 'not-reached', 'dry-run']);

/** 沿用高层目标入口，按目标类型分派。真实输入必须由当次上下文显式授权。 */
export class GoalOrchestrator {
  constructor(options = {}) {
    this.platform = options.platform;
    this.adb = options.adb;
    this.adOptions = { adb: options.adb, ocr: options.ocrClient ?? options.ocr, sleep: options.sleep, now: options.now };
    this.locator = options.locator;
    this.incrementExecutor = options.incrementExecutor;
    this.rewardClaimer = options.rewardClaimer;
    this.sessionGuard = options.sessionGuard;
    this.combatRuntime = options.combatRuntime;
    this.combatRuntimeFactory = options.combatRuntimeFactory;
    this.combatActive = false;
    this.wuwaOptions = { vision: options.vision, remote: options.remote, driver: options.driver,
      sleep: options.sleep, now: options.now, journal: options.journal, journalDir: options.journalDir };
    this.traceRecorder = options.traceRecorder;
    this.gapQueue = options.gapQueue ?? new NavigationGapQueue({ now: options.now });
    this.contextProvider = options.contextProvider;
    this.registry = options.registry;
    this.now = options.now ?? Date.now;
    this.profiles = new Map(Object.entries(options.profiles ?? {}));
    this.handlers = new Map();
    this.registerDefaultHandlers();
  }

  registerProfile(gameId, profile) {
    this.profiles.set(gameId, profile);
    return this;
  }

  registerHandler(kind, handler) {
    if (typeof kind !== 'string' || !kind.trim()) throw new Error('goal handler kind is required');
    if (typeof handler !== 'function') throw new Error('goal handler must be a function');
    this.handlers.set(kind.trim(), handler);
    return this;
  }

  async resolveProfile(goal) {
    if (this.platform && goal.platform && goal.platform !== this.platform) throw new Error('platform-mismatch');
    goal = { ...goal, platform: this.platform ?? goal.platform };
    const injected = goal.profile ?? this.profiles.get(goal.profileId ?? goal.gameId);
    if (!injected) {
      this.registry ??= ProfileRegistry.load();
      if (combatKinds.has(goal.kind)) return resolveCombatHostProfile(await this.registry, goal);
      return (await this.registry).resolve(goal);
    }
    // 老调用可用 ad 等宿主注册别名。内置游戏名属于明确的身份条件，不允许被别名覆盖。
    const different = goal.gameId && injected.gameId && goal.gameId !== injected.gameId;
    let alias = false;
    if (different && !goal.profile && !goal.profileId) {
      this.registry ??= ProfileRegistry.load();
      alias = !(await this.registry).list().some((entry) => entry.gameId === goal.gameId);
    }
    const conflict = (goal.profileId && goal.profileId !== injected.id)
      || (goal.platform && goal.platform !== injected.platform)
      || (goal.packageName && goal.packageName !== injected.packageName)
      || (goal.navigationPackage && goal.navigationPackage !== injected.navigationPackage)
      || (different && !alias);
    if (conflict) throw new Error('profile-selector-conflict');
    return injected;
  }

  registerDefaultHandlers() {
    for (const kind of ['locate_entity', 'upgrade_entity_once', 'upgrade_equipped_once']) {
      this.registerHandler(kind, (goal, profile, trace) => this.entity(goal, profile, trace));
    }
    for (const [kind, operation] of operationKinds) {
      this.registerHandler(kind, async (goal, profile, trace) => {
        if (!this.incrementExecutor) return handoff('increment-executor-not-configured');
        return this.incrementExecutor.execute(profile, goal.beforeSnapshot, {
          operation, exactDelta: goal.constraints?.exactCount ?? goal.constraints?.hours,
          context: goal.context, dryRun: isReadOnly(), revalidate: this.revalidate(goal, profile),
        }, trace);
      });
    }
    this.registerHandler('watch_ads', async (goal, profile, trace) => {
      if (!profile.adControls || !this.adOptions.adb || !this.adOptions.ocr) return handoff('ad-controller-not-configured');
      const controller = new NeteaseCloudAdTime({ ...this.adOptions, profile, dryRun: isReadOnly(),
        maxRewards: goal.constraints?.maxRewards });
      const result = await controller.run();
      for (const event of result.events) trace?.recordEvent?.('session-ad', { state: event.state });
      return result;
    });
    const combat = async (goal, _profile, trace, combatProfile) => {
      const scripted = goal.combatScript !== undefined;
      const runtime = this.combatRuntime ?? this.combatRuntimeFactory?.(combatProfile, {
        dryRun: isReadOnly(), traceRecorder: trace, scripted,
      });
      if (!runtime) return handoff('combat-runtime-not-configured');
      if (scripted && runtime.supportsCombatScripts !== true) return blocked('combat-script-runtime-required');
      const result = await runtime.runBattle(combatProfile, {
        ...goal.constraints, dryRun: isReadOnly(), signal: goal.signal,
        ...(scripted ? { combatScript: goal.combatScript, context: goal.context } : {}),
      });
      trace?.recordEvent?.('combat-finished', { status: result.status, reason: result.reason, steps: result.steps });
      // 低层沿用 dry-run-completed，日常计划统一用 dry-run，防止预览后继续执行其它步骤。
      if (result.status === 'dry-run-completed') return { ...result, status: 'dry-run' };
      return result;
    };
    for (const kind of combatKinds) this.registerHandler(kind, combat);

    // 整轮任务共用战斗互斥，内部调用单场处理器，避免嵌套抢锁。
    for (const kind of wuwaKinds) {
      this.registerHandler(kind, async (goal, profile, trace, binding) => {
        const task = new WuwaTask(this.wuwaOptions, goal, profile, this.revalidate(goal, profile));
        return task.run(() => combat({ kind: 'run_combat', signal: goal.signal }, profile, trace, binding));
      });
    }

    this.registerHandler('claim_rewards', async (goal, profile, trace) => {
      if (!this.rewardClaimer) return handoff('reward-claimer-not-configured');
      const options = { dryRun: isReadOnly(), maxRounds: goal.constraints?.maxRounds };
      if (goal.moduleId) return this.rewardClaimer.claimModule(profile, goal.moduleId, options, trace);
      return this.rewardClaimer.claimAllModules(profile, goal.moduleIds, options, trace);
    });
    this.registerHandler('ensure_session', async (goal, profile, trace) => {
      if (!this.sessionGuard) return handoff('session-guard-not-configured');
      return this.sessionGuard.ensureReady(profile, { ...goal.constraints, dryRun: isReadOnly() }, trace);
    });
    this.registerHandler('shutdown_session', async (goal, profile, trace) => {
      if (!this.sessionGuard) return handoff('session-guard-not-configured');
      return this.sessionGuard.shutdown(profile, {
        dryRun: isReadOnly(), initialMinutes: goal.context?.remainingMinutes,
      }, trace);
    });
  }

  revalidate(goal, profile) {
    return async () => {
      if (profile.packageName && this.adb?.foregroundPackage && await this.adb.foregroundPackage() !== profile.packageName) {
        throw new Error('foreground-package-mismatch');
      }
      return this.contextProvider ? this.contextProvider(profile, goal) : goal.context;
    };
  }

  async entity(goal, profile, trace) {
    if (!this.locator) return handoff('entity-locator-not-configured');
    const equipped = goal.kind === 'upgrade_equipped_once';
    const locating = goal.kind === 'locate_entity';
    const target = equipped ? goal.ownerTarget : goal.target;
    const exactDelta = goal.constraints?.exactLevelDelta ?? 1;
    if (!locating && (exactDelta !== 1 || !this.incrementExecutor)) return blocked('single-level-executor-required');
    if (!locating && profile.dailyTargets) {
      const configured = equipped && goal.equippedType === 'weapon' ? profile.dailyTargets.weaponOwner
        : profile.dailyTargets[target?.entityType];
      if (!configured || configured !== target?.name || (equipped && profile.dailyTargets[goal.equippedType]
        && profile.dailyTargets[goal.equippedType] !== goal.itemTarget?.name)) return blocked('unexpected-daily-target');
    }
    const dryRun = isReadOnly();
    const located = await this.locator.locateAndVerify(profile, target, trace, { dryRun });
    if (located.planned) return { status: 'dry-run', reason: 'would-select-entity', candidate: located.candidate };
    if (!located.verified) return handoff(located.reason ?? 'entity-not-verified');
    if (locating) return { status: 'completed', reason: 'entity-verified', detail: located.detail };
    let { detail, detailPacket } = located;
    let operation = profile.details?.[target.entityType]?.incrementOperation ?? 'level_up';
    if (equipped) {
      const link = profile.equippedTransitions?.[goal.equippedType];
      const spec = profile.details?.[goal.equippedType];
      if (!link || !spec || !goal.itemTarget?.name) return handoff('missing-equipped-transition');
      const field = detail.extra?.[link.ownerField];
      const ownerLink = matchesEntityName(field?.text, goal.itemTarget.name, goal.itemTarget.aliases);
      if (!ownerLink) return handoff('equipped-owner-unverified');
      const itemPattern = '^' + goal.itemTarget.name.replace(/[.*+?^${()}|[\]\\]/g, '\\$&') + '$';
      const point = link.entryPoint ?? locateButton(detailPacket, field, { patterns: [itemPattern] });
      if (!point) return handoff('equipment-entry-unverified');
      if (dryRun) return { status: 'dry-run', reason: 'would-inspect-equipment' };
      detailPacket = await tapAndRead(this.locator, detailPacket, point, spec.settleMs);
      detail = await this.locator.verifyDetailPage(detailPacket, spec, {
        ...goal.itemTarget, entityType: goal.equippedType, expectedOwner: located.detail.name, verifiedOwnerLink: ownerLink,
      });
      await trace?.recordFrame?.('verify-equipped', detailPacket, { scene: detail.matched ? 'game' : 'unknown', verified: detail.matched });
      if (!detail.matched) return handoff('equipped-item-mismatch');
      operation = link.incrementOperation ?? 'level_up';
    }
    const result = await this.incrementExecutor.execute(profile, detail, {
      operation, exactDelta, dryRun, context: goal.context, detailPacket, revalidate: this.revalidate(goal, profile),
    }, trace);
    return equipped ? { ...result, owner: located.detail, item: detail } : { ...result, target: detail };
  }

  /** 执行一次调用方提供的当天计划。未确认项不重试，不跨账号恢复，不隐式运行战斗。 */
  async executeDaily(plan) {
    return withInputMode(plan?.constraints?.dryRun, () => this.runSteps(plan ?? {}));
  }

  async runSteps({ steps, shutdown = true, ...base }) {
    if (!Array.isArray(steps) || !steps.length) return blocked('empty-daily-plan');
    // 脚本只能属于明确的一步，禁止从计划继承到多场战斗或误套在领奖目标上。
    if (base.combatScript !== undefined || base.constraints?.combatScript !== undefined) {
      return blocked('combat-script-must-be-on-step');
    }
    const dryRun = isReadOnly() || base.constraints?.dryRun !== false;
    let profile;
    try { profile = await this.resolveProfile(base); }
    catch { return blocked('invalid-daily-profile'); }
    const selectors = { profileId: profile.id, gameId: profile.gameId, platform: profile.platform,
      packageName: profile.packageName, navigationPackage: profile.navigationPackage };
    if (steps.some((step) => !step?.kind)) return blocked('invalid-daily-step');
    if (steps.some((step) => (step.profile && step.profile !== profile) || Object.entries(selectors)
      .some(([key, value]) => step[key] !== undefined && step[key] !== value))) return blocked('mixed-daily-profiles');
    const results = [];
    const startedAt = this.now();
    let first;
    const run = async (step) => {
      const goal = { ...step, profileId: profile.id, gameId: profile.gameId, profile,
        constraints: { ...base.constraints, ...step.constraints, dryRun: dryRun || step.constraints?.dryRun === true } };
      if (combatKinds.has(step.kind) || wuwaKinds.has(step.kind)) {
        if (base.taskKey != null || (base.combatBackend != null && base.combatBackend !== 'native')) {
          return blocked('native-combat-only');
        }
        const signals = [base.signal, step.signal].filter(Boolean);
        if (signals.length) goal.signal = AbortSignal.any(signals);
      }
      let context;
      try { context = this.contextProvider ? await this.contextProvider(profile, goal) : base.context; }
      catch { return blocked('daily-context-unavailable'); }
      if (!dryRun) {
        const problem = checkDailyContext(profile, context, this.now());
        if (problem) return blocked(problem);
        if (first && (context.account !== first.account || context.date !== first.date)) return blocked('session-identity-changed');
        first ??= { ...context };
      }
      return this.executeGoal({ ...goal, context }, batchContext);
    };
    for (const step of steps) {
      const result = await run(step);
      results.push({ kind: step.kind, ...result });
      if (!safeToContinue.has(result.status) || result.status === 'dry-run' || step.kind === 'shutdown_session') break;
    }
    const last = results.at(-1);
    const needsExit = shutdown && last.status !== 'dry-run' && last.kind !== 'shutdown_session' && !['blocked', 'handoff-human'].includes(last.status);
    const exit = needsExit ? await run({ kind: 'shutdown_session' }) : undefined;
    const status = !safeToContinue.has(last.status) ? last.status : exit && !safeToContinue.has(exit.status) ? exit.status
      : dryRun || last.status === 'dry-run' ? 'dry-run' : results.some((r) => r.status === 'skipped') ? 'partial' : 'completed';
    // 摘要供宿主写当周执行记录，原始 OCR、账号和设备标识不进入摘要。
    const summary = {
      profileId: profile.id, date: first?.date, dryRun, status, durationMs: this.now() - startedAt,
      startingMinutes: first?.remainingMinutes, remainingMinutes: (exit ?? last).remainingMinutes ?? last.endBalanceMinutes,
      steps: results.map((row) => ({ kind: safeCode(row.kind), status: safeCode(row.status), reason: safeCode(row.reason),
        confirmedRewards: row.claimedCount, actualValue: row.after?.value })),
      pending: steps.slice(results.length).map((s) => safeCode(s?.kind)),
      exitStatus: exit?.status ?? (last.kind === 'shutdown_session' ? last.status : undefined),
    };
    return { status, results, exit, summary };
  }

  async executeGoal(goal, source) {
    if (!goal?.kind || !this.handlers.has(goal.kind)) return handoff('unsupported-goal-kind');
    if (goal.constraints?.combatScript !== undefined || (goal.combatScript !== undefined && !combatKinds.has(goal.kind))) {
      return blocked('combat-script-must-be-on-step');
    }
    return withInputMode(goal.constraints?.dryRun, async () => {
      let trace;
      let outcome;
      try {
        const profile = await this.resolveProfile(goal);
        trace = await this.traceRecorder?.beginSession({ ...goal, gameId: profile.gameId, profileId: profile.id,
          dryRun: isReadOnly() }, { redactionPolicy: profile.screenshotExport });
        outcome = await this.dispatch(goal, profile, trace, source);
      } catch (error) {
        trace?.recordEvent?.('goal-error', { reason: error.message });
        outcome = handoff(error.message);
      }
      if (!safeToContinue.has(outcome.status)) {
        const stage = trace?.records?.findLast((r) => r.screenshot)?.label ?? 'goal-start';
        const gap = this.gapQueue.report({
          goalId: [safeCode(goal.profileId ?? goal.gameId), safeCode(goal.kind), safeCode(goal.moduleId)].filter(Boolean).join('/'),
          stateId: stage, reason: safeCode(outcome.reason) ?? 'unverified-outcome', sourceLayer: 'daily',
        });
        trace?.recordEvent?.('goal-handoff', { reason: gap.reason, stateId: stage });
      }
      await trace?.finalize?.({ status: outcome.status, reason: outcome.reason });
      return { ...outcome, ...(trace?.dir ? { traceDir: trace.dir } : {}) };
    });
  }

  async dispatch(goal, profile, trace, source) {
    if (wuwaKinds.has(goal.kind) && (profile.id !== 'wuwa-pc-daily' || profile.gameId !== 'wuwa'
      || profile.combatProfileId !== 'wuwa-pc-combat')) return blocked('wuwa-profile-required');
    if (!combatKinds.has(goal.kind) && !wuwaKinds.has(goal.kind)) return this.dispatchReady(goal, profile, trace, source);
    if (goal.signal?.aborted) return { status: 'cancelled', reason: 'aborted-by-signal' };
    // 已废弃的脚本请求不能静默变成本机键鼠操作。拒绝应先于会话恢复及其它输入。
    const selectors = [goal, goal.constraints ?? {}];
    if (selectors.some((s) => s.taskKey != null || (s.combatBackend != null && s.combatBackend !== 'native'))) {
      return blocked('native-combat-only');
    }
    if (this.combatActive) return blocked('combat-already-running');
    this.combatActive = true;
    try {
      const scripted = goal.combatScript !== undefined;
      const combat = await resolveNativeCombatProfile(profile, scripted);
      if (!combat) return blocked('combat-profile-required');
      if (this.adb && combat.platform === 'windows-vd') return blocked('combat-platform-mismatch');
      if (scripted && this.combatRuntime && this.combatRuntime.supportsCombatScripts !== true) {
        return blocked('combat-script-runtime-required');
      }
      return await this.dispatchReady(goal, profile, trace, source, combat);
    } catch (error) {
      if (error instanceof CombatScriptError) return blocked(error.message);
      throw error;
    } finally {
      this.combatActive = false;
    }
  }

  async dispatchReady(goal, profile, trace, source, combat) {
    if (profile.gameId === 'blue-star' && profile.packageName !== 'com.manjuu.promilia.cloud') return blocked('unofficial-blue-star-client');
    const context = this.contextProvider && source !== batchContext ? await this.contextProvider(profile, goal) : goal.context;
    const scripted = combat && goal.combatScript !== undefined;
    if (scripted) {
      // 在恢复会话、点击或按键之前完成整份编译。运行时只接收不可修改的本场指令表。
      const program = compileCombatScript(combat, goal.combatScript, context);
      goal = { ...goal, combatScript: program };
      if (goal.ensureSession && !profile.session) return blocked('combat-session-not-configured');
    }
    if (!isReadOnly() && this.adb?.foregroundPackage && profile.packageName && goal.kind !== 'watch_ads'
      && await this.adb.foregroundPackage() !== profile.packageName) return blocked('foreground-package-mismatch');
    if (!isReadOnly() && (profile.screenshotExport?.strict || defaultPcCombat(combat?.id) || scripted)
      && !['shutdown_session', 'ensure_session'].includes(goal.kind)) {
      const problem = checkDailyContext(profile, context, this.now());
      if (problem) return blocked(problem);
      if (scripted && profile.packageName && context.remainingMinutes <= 0) return blocked('cloud-time-exhausted');
    }
    if (goal.ensureSession) {
      if (!this.sessionGuard) return handoff('session-guard-not-configured');
      const ready = await this.sessionGuard.ensureReady(profile, { ...goal.sessionOptions, dryRun: isReadOnly() }, trace);
      if (ready.status !== 'ready') return { status: ready.status, reason: ready.reason, guard: ready };
    }
    return await this.handlers.get(goal.kind)({ ...goal, context }, profile, trace, combat);
  }
}
