import { isReadOnly, withInputMode } from '../execution/input-guard.js';
import { FreezeAwareClock } from '../computation/combat/freeze-clock.js';
import { CombatStateTracker } from '../computation/combat/combat-state.js';
import { CombatStrategyRegistry } from '../computation/combat/strategy-registry.js';
import { CombatSensor } from '../recognition/combat-sensor.js';

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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
    this.traceRecorder = options.traceRecorder;
    this.now = options.now ?? (() => Date.now());
    this.sleep = options.sleep ?? defaultSleep;
  }

  /**
   * 执行一场受控战斗循环。
   * 支持 dryRun 模式（默认开启，仅采集感知并输出计划动作与证据），退出时必定调用 releaseAll()。
   */
  async runBattle(combatProfile, goal = {}) {
    const dryRun = goal.dryRun ?? this.executor.dryRun;
    return withInputMode(dryRun, () => this.runLoop(combatProfile, goal));
  }

  async runLoop(combatProfile, goal) {
    const clock = new FreezeAwareClock({ now: this.now });
    const state = new CombatStateTracker({
      teamSize: combatProfile.teamSize ?? 4,
      enterStrictFrames: combatProfile.enterStrictFrames ?? 2,
      exitGraceMs: combatProfile.exitGraceMs ?? 1500,
      retargetSettleMs: combatProfile.retargetSettleMs ?? 250,
      switchCooldownMs: combatProfile.switchCooldownMs ?? 1000,
      roles: combatProfile.roles ?? [],
    });
    const strategy = this.registry.create(combatProfile.strategy ?? 'rotation-dsl', combatProfile.strategyConfig ?? {});
    const timeoutMs = Math.max(500, Number(goal.timeoutMs ?? combatProfile.defaultTimeoutMs ?? 180_000));
    const pollIntervalMs = Math.max(10, Number(combatProfile.pollIntervalMs ?? 60));
    const maxSteps = Math.max(1, Number(goal.maxSteps ?? 2000));
    const autoLock = combatProfile.autoLock !== false;

    const actions = [];
    let lastActionAt = 0;
    let steps = 0;
    let finalSettlement = null;

    try {
      while (clock.elapsed() < timeoutMs && steps < maxSteps) {
        if (goal.signal?.aborted) {
          return { status: 'cancelled', reason: 'aborted-by-signal', entered: state.entered, steps, actions };
        }
        const packet = await this.vision.captureFresh({
          minCapturedAt: lastActionAt,
          timeoutMs: Math.min(5000, timeoutMs),
        });
        this.executor.mapper?.setScreenSize?.(packet.width, packet.height);

        if (packet.anomaly !== 'none') {
          await this.traceRecorder?.recordFrame?.('combat-anomaly', packet, { anomaly: packet.anomaly });
          return { status: 'aborted', reason: packet.anomaly, entered: state.entered, steps, actions };
        }

        const obs = await this.sensor.observe(packet, combatProfile);
        if (obs.settlement?.matched) {
          finalSettlement = obs.settlement;
          await this.traceRecorder?.recordFrame?.('combat-settlement', packet, { obs });
          return {
            status: 'completed',
            reason: 'settlement-confirmed',
            entered: state.entered,
            steps,
            durationMs: clock.elapsed(),
            settlement: finalSettlement,
            actions,
          };
        }

        const phase = state.update(obs, clock);
        if (phase === 'OUT_OF_COMBAT' && state.entered) {
          return {
            status: 'ended',
            reason: state.endReason || 'out-of-combat',
            entered: true,
            steps,
            durationMs: clock.elapsed(),
            actions,
          };
        }
        if (phase === 'OUT_OF_COMBAT' || phase === 'UNCERTAIN') {
          await this.sleep(pollIntervalMs);
          continue;
        }

        const plannedAction = (autoLock && !obs.targetLocked)
          ? { type: 'combat.lock_target', ruleId: 'auto-lock' }
          : strategy.decide(obs, state, clock);

        if (plannedAction.type === 'combat.ult') {
          // 释放终结技后开启保护窗口，避免演出遮挡 HUD 引发误判脱战
          state.forceCombatWindow(clock.now() + Number(combatProfile.ultForceWindowMs ?? 3000));
        }

        const execRes = isReadOnly() ? { executed: false, dryRun: true } : await this.executor.execute(plannedAction);
        steps += 1;
        actions.push({ step: steps, frameSeq: packet.frameSeq, phase, action: plannedAction, execRes });
        await this.traceRecorder?.recordFrame?.(`combat-step-${steps}`, packet, { obs, plannedAction, execRes });

        if (execRes.executed && Number.isFinite(execRes.completedAt)) {
          lastActionAt = execRes.completedAt;
        }
        if ((isReadOnly() || this.executor.dryRun) && steps >= (goal.maxDryRunSteps ?? 1)) {
          return {
            status: 'dry-run-completed',
            reason: 'dry-run-step-limit',
            entered: state.entered,
            steps,
            durationMs: clock.elapsed(),
            actions,
          };
        }
        await this.sleep(pollIntervalMs);
      }

      const reason = steps >= maxSteps ? 'max-steps-reached' : 'combat-timeout';
      return { status: 'stopped', reason, entered: state.entered, steps, durationMs: clock.elapsed(), actions };
    } finally {
      if (!isReadOnly()) await this.executor.releaseAll();
    }
  }
}
