import { describe, expect, it, vi } from 'vitest';
import { GoalOrchestrator } from '../../src/runtime/goal-orchestrator.js';

const pc = { id: 'endfield-pc-combat', gameId: 'endfield', platform: 'windows-vd' };
const external = { kind: 'run_dungeon_combat', combatBackend: 'ok-script', taskKey: 'single', requestId: 'manual-one' };

function host(options = {}) {
  const native = vi.fn(async () => ({ status: 'dry-run', reason: 'native' }));
  const bridge = vi.fn(async () => ({ status: 'dry-run', reason: 'external' }));
  const runtime = new GoalOrchestrator({
    combatRuntime: { runBattle: native }, okScriptBridge: { runBattle: bridge }, ...options,
  });
  return { native, bridge, runtime };
}

describe('战斗目标的显式通道选择', () => {
  it.each(['run_combat', 'run_dungeon_combat'])('原生 %s 不根据桥接器是否存在自动切换', async (kind) => {
    const { runtime, native, bridge } = host();
    expect((await runtime.executeGoal({ kind, profile: pc })).reason).toBe('native');
    expect(native).toHaveBeenCalledOnce();
    expect(bridge).not.toHaveBeenCalled();
  });

  it('显式选择 PC 桥接，父级预览不可解除，脚本路径不可从目标透传', async () => {
    const { runtime, bridge, native } = host();
    const result = await runtime.executeDaily({
      profileId: 'endfield-pc-daily',
      steps: [{ ...external, constraints: { filePath: 'unapproved.py', dryRun: false } }],
    });
    expect(result.status).toBe('dry-run');
    expect(bridge.mock.calls[0][1]).toMatchObject({ taskKey: 'single', requestId: 'manual-one', dryRun: true });
    expect(bridge.mock.calls[0][1]).not.toHaveProperty('filePath');
    expect(native).not.toHaveBeenCalled();
  });

  it.each(['cloud-endfield-daily', 'cloud-dna-daily', 'cloud-blue-star-daily'])(
    '拒绝 %s 且不提前恢复会话', async (profileId) => {
      const ensureReady = vi.fn();
      const { runtime, bridge, native } = host({ sessionGuard: { ensureReady } });
      const result = await runtime.executeGoal({ ...external, profileId, ensureSession: true });
      expect(result.reason).toBe('ok-script-endfield-pc-only');
      expect(ensureReady).not.toHaveBeenCalled();
      expect(native).not.toHaveBeenCalled();
      expect(bridge).not.toHaveBeenCalled();
    },
  );

  it('桥接缺失或通道未知时不转交原生引擎', async () => {
    const { runtime, native } = host({ okScriptBridge: null });
    expect((await runtime.executeGoal({ ...external, profile: pc })).reason).toBe('ok-script-not-configured');
    expect((await runtime.executeGoal({ ...external, profile: pc, combatBackend: 'auto' })).reason)
      .toBe('unknown-combat-backend');
    expect(native).not.toHaveBeenCalled();
  });
});
