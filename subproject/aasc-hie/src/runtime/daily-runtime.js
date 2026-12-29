import { guardDriver } from '../execution/input-guard.js';
import { VisionPipeline } from '../recognition/vision-pipeline.js';
import { ExecutionTraceRecorder } from '../recognition/execution-trace-recorder.js';
import { ScrollListTraverser } from './scroll-list-traverser.js';
import { EntityLocator } from './entity-locator.js';
import { SafeIncrementExecutor } from './safe-increment-executor.js';
import { RewardClaimExecutor } from './reward-claim-executor.js';
import { SessionGuard } from './session-guard.js';
import { GoalOrchestrator } from './goal-orchestrator.js';
import { ProfileRegistry } from './profile-registry.js';
import { createNativeCombatRuntime, pcCombatId } from './native-combat.js';

function pixels(point, packet) {
  const { x, y } = point;
  const px = point.normalized ? Math.round(x * (packet.width - 1)) : Math.round(x);
  const py = point.normalized ? Math.round(y * (packet.height - 1)) : Math.round(y);
  if (![px, py].every(Number.isSafeInteger) || px < 0 || py < 0 || px >= packet.width || py >= packet.height) {
    throw new Error('input-outside-frame');
  }
  return [px, py];
}

/** 只接收宿主显式注入的一个设备适配器，创建运行时不会启动客户端、连接设备或发送按键。 */
export function dailyDriver({ adb, remote }) {
  if (Boolean(adb) === Boolean(remote)) throw new Error('one-daily-input-adapter-required');
  return guardDriver({
    async tapPoint(point, packet) {
      const [x, y] = pixels(point, packet);
      if (adb) return adb.tap(x, y);
      return remote.click({ x: x / (packet.width - 1), y: y / (packet.height - 1) });
    },
    async scrollStep(step, packet) {
      if (step.kind === 'wheel' && remote) return remote.scroll(step.dx, step.dy);
      if (!adb || !step.from || !step.to) throw new Error('unsupported-scroll-step');
      const at = ([x, y]) => pixels({ x, y, normalized: true }, packet);
      return adb.swipe(...at(step.from), ...at(step.to), step.durationMs);
    },
  });
}

export async function createDailyRuntime(options = {}) {
  const registry = options.registry ?? await ProfileRegistry.load();
  const driver = options.driver ?? dailyDriver(options);
  const frameSource = options.frameSource ?? options.remote ?? (options.adb?.screenshot
    ? { next: async () => ({ buffer: await options.adb.screenshot(), source: 'adb' }) } : undefined);
  const vision = options.vision ?? new VisionPipeline({ ...options, frameSource, ocrClient: options.ocrClient ?? options.ocr });
  const shared = { ...options, registry, driver, vision };
  const traverser = new ScrollListTraverser(shared);
  const traceRecorder = options.traceRecorder ?? (options.outputRoot ? new ExecutionTraceRecorder(options) : undefined);
  // 日常本身不加载战斗文件。只有明确的 PC 终末地单场目标才按本次权限装配键鼠执行器。
  const combatRuntimeFactory = (profile, execution) => {
    if (!options.remote || options.adb || profile.id !== pcCombatId
      || profile.gameId !== 'endfield' || profile.platform !== 'windows-vd') return null;
    return createNativeCombatRuntime(profile, {
      remote: options.remote, vision, now: options.now, sleep: options.sleep,
      combatRegistry: options.combatRegistry, ...execution,
    });
  };
  return new GoalOrchestrator({
    ...shared, traceRecorder, combatRuntimeFactory,
    platform: options.platform ?? (options.adb ? 'android-adb' : options.remote ? 'windows-vd' : undefined),
    locator: new EntityLocator({ ...shared, traverser }),
    incrementExecutor: new SafeIncrementExecutor(shared),
    rewardClaimer: new RewardClaimExecutor(shared),
    sessionGuard: new SessionGuard(shared),
  });
}
