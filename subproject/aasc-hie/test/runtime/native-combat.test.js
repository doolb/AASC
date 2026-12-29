import { describe, expect, it, vi } from 'vitest';
import { createDailyRuntime } from '../../src/runtime/daily-runtime.js';
import { createNativeCombatRuntime, loadNativeCombatProfile } from '../../src/runtime/native-combat.js';

const dailyId = 'endfield-pc-daily';
const combatId = 'endfield-pc-combat';
const context = {
  date: '2026-12-29', account: 'test-account', gameId: 'endfield', accountVerified: true, stateVerified: true,
};
const battle = { kind: 'run_combat', profileId: dailyId, constraints: { dryRun: false }, context };
const enemy = { enemy: true };
const link = { enemy: true, locked: true, link: true };

// 只替代画面采集、局部识别及设备传输。使用真实配置、感知器、状态机、排轴、限频和输入映射。
function host(frames = [{}]) {
  let elapsed = 0;
  let index = 0;
  const now = () => Date.UTC(2026, 11, 29, 4) + elapsed;
  const sleep = async (ms) => { elapsed += ms; };
  const image = { width: 320, height: 200, data: new Uint8Array(320 * 200 * 4) };
  const remote = { middleClick: vi.fn(), tap: vi.fn(), click: vi.fn(), releaseAll: vi.fn() };
  const vision = {
    ocrClient: { read: vi.fn() },
    captureFresh: vi.fn(async () => {
      const frame = frames[index] ?? frames.at(-1);
      index += 1;
      return {
        frameSeq: index, capturedAt: now(), width: image.width, height: image.height,
        anomaly: 'none', image, ...frame,
      };
    }),
    findColorRectangles: (packet) => packet.enemy ? [{}] : [],
    measureColorRatio: (packet, roi) => ({
      ratio: Number(Boolean((packet.locked && roi[0] === .42) || (packet.link && roi[0] === .76))),
      horizontalFill: 0,
    }),
    readRoiOcr: vi.fn(async (packet) => ({ text: packet.text ?? '', boxes: [] })),
  };
  return { vision, remote, now, sleep };
}

describe('纯 JS 单场战斗入口', () => {
  it('使用内置标识并区分主机和触控配置', async () => {
    await expect(loadNativeCombatProfile('../endfield/pc.profile.json')).rejects.toThrow('unknown-combat-profile');
    const profile = await loadNativeCombatProfile(combatId);
    const options = host([enemy]);
    expect(() => createNativeCombatRuntime(profile, { vision: options.vision, adb: {} }))
      .toThrow('combat-platform-mismatch');
    const runtime = createNativeCombatRuntime(profile, options);
    const preview = await runtime.runBattle();
    expect(preview).toMatchObject({ status: 'dry-run-completed', entered: true, frames: 2, steps: 1 });
    expect(preview.actions[0].action.type).toBe('combat.lock_target');
    expect(options.remote.middleClick).not.toHaveBeenCalled();
    expect(options.remote.releaseAll).not.toHaveBeenCalled();
  });

  it('父计划默认只读，单步不能解除，也不会继续执行后面的任务', async () => {
    const options = host([link]);
    const runtime = await createDailyRuntime(options);
    const outcome = await runtime.executeDaily({
      profileId: dailyId, steps: [{ kind: 'run_dungeon_combat', constraints: { dryRun: false } }, { kind: 'claim_rewards' }],
    });
    expect(outcome.status).toBe('dry-run');
    expect(outcome.results).toHaveLength(1);
    expect(outcome.results[0].actions[0].action.type).toBe('combat.link');
    expect(options.remote.tap).not.toHaveBeenCalled();
    expect(options.remote.releaseAll).not.toHaveBeenCalled();
  });

  it('未发现敌人时默认只观察四帧', async () => {
    const options = host();
    const runtime = await createDailyRuntime(options);
    const result = await runtime.executeGoal({ profileId: combatId, kind: 'run_combat' });
    expect(result).toMatchObject({ status: 'dry-run', entered: false, frames: 4, steps: 0 });
    expect(options.remote.releaseAll).not.toHaveBeenCalled();
  });

  it.each([
    ['作战成功', 'completed', 'settlement-confirmed'],
    ['挑战失败', 'failed', 'combat-failed'],
    ['再次挑战', 'uncertain', 'settlement-unverified'],
    ['作战失败 挑战成功', 'uncertain', 'settlement-unverified'],
  ])('本场入战后根据 %s 区分结果并释放输入', async (text, status, reason) => {
    const options = host([enemy, enemy, link, { text }]);
    const runtime = await createDailyRuntime(options);
    const result = await runtime.executeGoal({ ...battle, profileId: combatId, kind: 'run_dungeon_combat' });
    expect(result).toMatchObject({ status, reason, entered: true, steps: 2, frames: 4 });
    expect(options.remote.middleClick).toHaveBeenCalledTimes(1);
    expect(options.remote.tap).toHaveBeenCalledWith(0x45, 45);
    expect(options.remote.click).not.toHaveBeenCalled();
    expect(options.remote.releaseAll).toHaveBeenCalledTimes(1);
    expect(options.vision.readRoiOcr.mock.calls.at(-1)[2].bypassCache).toBe(true);
  });

  it.each([
    [[{ text: '作战成功' }], 'uncertain', 'preexisting-settlement'],
    [[enemy, { ...enemy, frameSeq: 1 }], 'aborted', 'stale-combat-frame'],
    [[enemy, { anomaly: 'black-frame' }], 'aborted', 'black-frame'],
    [[{}], 'stopped', 'combat-timeout'],
  ])('入战证据不足时不下发战斗动作 %#', async (frames, status, reason) => {
    const options = host(frames);
    const runtime = await createDailyRuntime(options);
    const result = await runtime.executeGoal({ ...battle, constraints: { dryRun: false, timeoutMs: 120 } });
    expect(result).toMatchObject({ status, reason, steps: 0 });
    expect(options.remote.middleClick).not.toHaveBeenCalled();
    expect(options.remote.releaseAll).toHaveBeenCalledTimes(1);
  });

  it('丢失目标后等待脱战，不能将脱战当作成功', async () => {
    const options = host([enemy, enemy, {}]);
    const runtime = await createDailyRuntime(options);
    const result = await runtime.executeGoal(battle);
    expect(result).toMatchObject({ status: 'ended', reason: 'combat-evidence-lost', steps: 1 });
    expect(options.remote.middleClick).toHaveBeenCalledTimes(1);
    expect(options.remote.click).not.toHaveBeenCalled();
  });

  it('锁敌不生效时留出冷却时间并限制重试', async () => {
    const options = host([enemy]);
    const runtime = await createDailyRuntime(options);
    const result = await runtime.executeGoal(battle);
    expect(result).toMatchObject({ status: 'uncertain', reason: 'target-lock-unconfirmed', steps: 3 });
    expect(result.durationMs).toBeGreaterThanOrEqual(900);
    expect(options.remote.middleClick).toHaveBeenCalledTimes(3);
    expect(options.remote.releaseAll).toHaveBeenCalledTimes(1);
  });

  it('旧通道、缺少账号证据、缺少结算识别以及手机日常均不能触发 PC 输入', async () => {
    const options = host([enemy]);
    const runtime = await createDailyRuntime(options);
    for (const legacy of [{ combatBackend: 'external' }, { taskKey: 'old' }]) {
      const result = await runtime.executeGoal({ ...battle, ...legacy, ensureSession: true });
      expect(result).toMatchObject({ status: 'blocked', reason: 'native-combat-only' });
    }
    const unverified = await runtime.executeGoal({ ...battle, context: { ...context, accountVerified: false } });
    expect(unverified).toMatchObject({ status: 'blocked', reason: 'account-unverified' });
    options.vision.ocrClient = undefined;
    expect(await runtime.executeGoal(battle)).toMatchObject({ reason: 'combat-settlement-ocr-required' });
    const mobile = await createDailyRuntime({ ...options, remote: undefined, adb: {} });
    const result = await mobile.executeGoal({ ...battle, profileId: 'cloud-endfield-daily' });
    expect(result).toMatchObject({ status: 'blocked', reason: 'combat-profile-required' });
    expect(options.vision.captureFresh).not.toHaveBeenCalled();
    expect(options.remote.releaseAll).not.toHaveBeenCalled();
  });

  it('同一宿主拒绝并发，识别中取消后可开始新的只读观察', async () => {
    const options = host([enemy]);
    const controller = new AbortController();
    const runtime = await createDailyRuntime(options);
    let concurrent;
    options.vision.readRoiOcr.mockImplementationOnce(async () => {
      concurrent = await runtime.executeGoal(battle);
      controller.abort();
      return { text: '', boxes: [] };
    });
    const result = await runtime.executeGoal({ ...battle, signal: controller.signal });
    expect(concurrent).toMatchObject({ status: 'blocked', reason: 'combat-already-running' });
    expect(result).toMatchObject({ status: 'cancelled', steps: 0 });
    expect(options.remote.releaseAll).toHaveBeenCalledTimes(1);
    const preview = await runtime.executeGoal({ profileId: dailyId, kind: 'run_combat' });
    expect(preview.status).toBe('dry-run');
    expect(options.remote.middleClick).not.toHaveBeenCalled();
  });
});
