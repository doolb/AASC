import { describe, expect, it, vi } from 'vitest';
import { compileCombatScript } from '../../src/computation/combat/script-compiler.js';
import { createDailyRuntime } from '../../src/runtime/daily-runtime.js';
import { createNativeCombatRuntime, loadNativeCombatProfile } from '../../src/runtime/native-combat.js';

const endfield = 'endfield-pc-combat';
const dna = 'dna-pc-periodic-combat';
const yihuan = 'yihuan-cloud-android-combat';
const blueStar = 'blue-star-cloud-android-combat';
const rotation = (sequence) => ({ format: 'ok-end-field', sequence });
const periodic = (技能 = '战技', 释放间隔 = 0.3) => ({ format: 'ok-duet-night-abyss', settings: { 技能, 释放间隔 } });
const combo = (text) => ({ format: 'ok-nte', combo: text });
const plans = (...items) => ({ format: 'aasc-blue-star', plans: items });
const team = ['兰香子', '角色乙', '角色丙'];
const localPlan = { id: 'lead', team: ['兰香子', null, null], sequence: 'switch(2),attack' };
const generic = { id: 'any', team: [null, null, null], sequence: 'dodge' };
const fighting = { enemyPresent: true, targetLocked: true, currentSlot: 0, skillBar: 1 };
const finish = { settlement: { matched: true, outcome: 'completed' } };

// 使用明确的时间与单帧战斗观测，不生成外部进程、真实设备连接或实际输入。
async function fixture(id, frames = [fighting]) {
  const profile = await loadNativeCombatProfile(id);
  const context = {
    date: '2026-12-29', account: 'sample', accountVerified: true, gameId: profile.gameId, stateVerified: true,
    packageName: profile.packageName, remainingMinutes: 20, team, teamVerified: true,
  };
  let elapsed = 0;
  let index = 0;
  const now = () => Date.UTC(2026, 11, 29, 2) + elapsed;
  const sleep = async (ms) => { elapsed += ms; };
  const vision = {
    captureFresh: vi.fn(async () => ({
      frameSeq: ++index, capturedAt: now(), width: 1000, height: 600, anomaly: 'none',
    })),
  };
  const sensor = { observe: vi.fn(async () => frames[index - 1] ?? frames.at(-1)) };
  const remote = { tap: vi.fn(), middleClick: vi.fn(), releaseAll: vi.fn(), click: vi.fn() };
  const adb = { tap: vi.fn(), swipe: vi.fn(), foregroundPackage: vi.fn(async () => profile.packageName) };
  const device = profile.packageName ? { adb } : { remote };
  const options = { ...device, now, sleep, vision, sensor, dryRun: false };
  const runtime = createNativeCombatRuntime(profile, options);
  const run = (combatScript, changes = {}) => runtime.runBattle(profile, {
    context, combatScript, dryRun: false, maxFrames: 120, ...changes,
  });
  return { profile, context, options, runtime, run, sensor, vision, remote, adb };
}

describe('四种脚本的输入边界', () => {
  it('解析固定排轴中的中英文逗号、槽位、连携和时间', async () => {
    const profile = await loadNativeCombatProfile(endfield);
    const parsed = compileCombatScript(profile, rotation(' 4，ult_1,e, sleep_0.25, normal_2, '));
    expect(parsed.steps).toEqual([
      { type: 'combat.skill', slot: 3 }, { type: 'combat.ult', slot: 0 }, { type: 'combat.link' },
      { type: 'wait', durationMs: 250 }, { type: 'normal', durationMs: 2000 },
    ]);
    expect(Object.isFrozen(parsed.steps[0])).toBe(true);
  });

  it.each([
    [endfield, rotation('1,e,ult_5')], [endfield, rotation('1,sleep_-1')], [endfield, rotation('normal_0')],
    [endfield, rotation('sleep_1')], [endfield, rotation('1,'.repeat(129))], [endfield, combo('skill')],
    [dna, periodic('战技', 0.01)], [dna, periodic('任意按键')], [dna, periodic('普攻', Infinity)],
    [yihuan, combo('skill, keypress(f1)')], [yihuan, combo('wait(0.1),l_hold(10)')],
    [yihuan, combo('l_click, if skill: ultimate')], [yihuan, { ...combo('skill'), path: 'plugin.py' }],
    [blueStar, plans(localPlan, { ...generic, sequence: 'switch(4)' })],
    [blueStar, plans(localPlan, localPlan)], [blueStar, plans({ ...generic, team: [null] })],
  ])('整份拒绝非法、越界和跨端输入，不先执行合法前缀 %#', async (id, source) => {
    const f = await fixture(id);
    expect(await f.run(source)).toMatchObject({ status: 'blocked' });
    expect(f.vision.captureFresh).not.toHaveBeenCalled();
    expect(f.remote.releaseAll).not.toHaveBeenCalled();
    expect(f.adb.tap).not.toHaveBeenCalled();
  });

  it('蓝色星原按三槽顺序选择首个匹配项，拒绝未知队伍和无匹配方案', async () => {
    const f = await fixture(blueStar);
    const script = plans(localPlan, generic);
    const first = await f.run(script, { dryRun: true });
    expect(first.script).toMatchObject({ planId: 'lead', step: 1 });
    expect(first.actions[0].action).toMatchObject({ type: 'combat.switch_char', slot: 1 });
    const reordered = await f.run(plans(generic, localPlan), { dryRun: true });
    expect(reordered.script.planId).toBe('any');
    expect(reordered.actions[0].action.type).toBe('combat.dodge');
    const missing = await f.run(script, { context: { ...f.context, teamVerified: false } });
    expect(missing).toMatchObject({ status: 'blocked', reason: 'combat-team-unverified' });
    const mismatch = await f.run(plans(localPlan), { context: { ...f.context, team: [...team].reverse() } });
    expect(mismatch).toMatchObject({ status: 'blocked', reason: 'combat-team-not-matched' });
    expect(f.adb.tap).not.toHaveBeenCalled();
  });
});

describe('通过日常宿主接入显式脚本', () => {
  it.each([
    [endfield, rotation('1,e'), 'combat.skill'],
    [dna, periodic('终结技'), 'combat.ult'],
    [yihuan, combo('l_click,wait(0.2)'), 'combat.normal_attack'],
    [blueStar, plans(localPlan, generic), 'combat.switch_char'],
  ])('从 %s 的战斗配置选择对应宿主，默认只预览一个动作', async (id, combatScript, actionType) => {
    const f = await fixture(id);
    const image = { width: 320, height: 200, data: new Uint8Array(320 * 200 * 4) };
    let seq = 0;
    const vision = {
      captureFresh: async () => ({
        frameSeq: ++seq, capturedAt: f.options.now(), width: image.width, height: image.height, image, anomaly: 'none',
      }),
      findColorRectangles: () => [{}],
      measureColorRatio: (_packet, roi) => {
        const sensors = f.profile.sensors;
        const present = [sensors.targetLock?.roi, sensors.slotArrows?.slots[0], sensors.skillBar?.segments[0]]
          .some((target) => target && target.every((value, i) => value === roi[i]));
        return { ratio: Number(present), horizontalFill: Number(present) };
      },
    };
    const runtime = await createDailyRuntime({ ...f.options, vision });
    const result = await runtime.executeGoal({ kind: 'run_dungeon_combat', profileId: id, context: f.context, combatScript });
    expect(result).toMatchObject({ status: 'dry-run', steps: 1, script: { format: combatScript.format } });
    expect(result.actions[0].action.type).toBe(actionType);
    expect(f.adb.tap).not.toHaveBeenCalled();
    expect(f.remote.tap).not.toHaveBeenCalled();
    expect(f.remote.releaseAll).not.toHaveBeenCalled();
  });

  it('浏览器不接 PC 按键，普通日常步骤和计划不能携带脚本', async () => {
    const f = await fixture(yihuan);
    const runtime = await createDailyRuntime(f.options);
    const browser = await runtime.executeGoal({
      kind: 'run_combat', profileId: 'cloud-dna-daily', combatScript: periodic(),
    });
    expect(browser).toMatchObject({ status: 'blocked', reason: 'combat-profile-required' });
    const plan = await runtime.executeDaily({
      profileId: 'cloud-yihuan-daily', combatScript: combo('l_click'), steps: [{ kind: 'run_combat' }],
    });
    expect(plan).toMatchObject({ status: 'blocked', reason: 'combat-script-must-be-on-step' });
    const reward = await runtime.executeGoal({
      kind: 'claim_rewards', profileId: 'cloud-yihuan-daily', combatScript: combo('l_click'),
    });
    expect(reward.status).toBe('blocked');
    expect(f.vision.captureFresh).not.toHaveBeenCalled();
  });

  it('蓝色星原沿用官方日常配置，真实输入前拒绝未核实阵容与空余额', async () => {
    const f = await fixture(blueStar);
    const runtime = await createDailyRuntime({ ...f.options, combatRuntime: f.runtime });
    const goal = {
      kind: 'run_combat', profileId: 'cloud-blue-star-daily', combatScript: plans(localPlan),
      constraints: { dryRun: false, maxSteps: 1 },
    };
    const missing = await runtime.executeGoal({ ...goal, context: { ...f.context, teamVerified: false } });
    expect(missing).toMatchObject({ status: 'blocked', reason: 'combat-team-unverified' });
    const empty = await runtime.executeGoal({ ...goal, context: { ...f.context, remainingMinutes: 0 } });
    expect(empty).toMatchObject({ status: 'blocked', reason: 'cloud-time-exhausted' });
    expect(f.vision.captureFresh).not.toHaveBeenCalled();
    const selected = await runtime.executeGoal({ ...goal, context: f.context });
    expect(selected).toMatchObject({ status: 'stopped', steps: 1, script: { planId: 'lead' } });
    expect(f.adb.tap).toHaveBeenCalledTimes(1);
  });

  it('旧运行时不得忽略脚本并回退到普通策略', async () => {
    const f = await fixture(endfield);
    const legacy = { runBattle: vi.fn() };
    const runtime = await createDailyRuntime({ ...f.options, combatRuntime: legacy });
    const result = await runtime.executeGoal({ kind: 'run_combat', profileId: endfield, combatScript: rotation('2') });
    expect(result).toMatchObject({ status: 'blocked', reason: 'combat-script-runtime-required' });
    expect(legacy.runBattle).not.toHaveBeenCalled();
  });
});

describe('单场执行时钟与输入反馈', () => {
  it('终末地等待技力消耗和连携消退，未确认时不重复发送', async () => {
    const linked = { ...fighting, skillBar: 0, linkReady: true };
    const ult = { ...linked, linkReady: false, ultsReady: [false, true] };
    const f = await fixture(endfield, [fighting, fighting, fighting, linked, linked, ult, finish]);
    const result = await f.run(rotation('4,e,ult_2'));
    expect(result).toMatchObject({ status: 'completed', steps: 3 });
    expect(f.remote.tap.mock.calls).toEqual([[0x34, 45], [0x45, 45], [0x32, 550]]);
    expect(f.remote.releaseAll).toHaveBeenCalledTimes(1);
  });

  it('终末地把按键未确认和等待就绪超时分开处理', async () => {
    const f = await fixture(endfield);
    const unconfirmed = await f.run(rotation('1'));
    expect(unconfirmed).toMatchObject({ status: 'uncertain', reason: 'combat-action-unconfirmed', steps: 1 });
    expect(f.remote.tap).toHaveBeenCalledTimes(1);
    const fallback = await f.run(rotation('e'), { maxSteps: 1 });
    expect(fallback.script.mode).toBe('normal-fallback');
    expect(fallback.actions[0].action.type).toBe('combat.skill');
  });

  it('等待期间持续识别结果，不插入锁敌，不阻塞取消', async () => {
    const unlocked = { ...fighting, targetLocked: false };
    const f = await fixture(endfield, [unlocked, unlocked, finish]);
    expect(await f.run(rotation('sleep_5,2'))).toMatchObject({ status: 'completed', steps: 0 });
    expect(f.remote.middleClick).not.toHaveBeenCalled();
    const next = await fixture(endfield);
    const controller = new AbortController();
    next.sensor.observe.mockImplementation(async (packet) => {
      if (packet.frameSeq === 3) controller.abort();
      return fighting;
    });
    const cancelled = await next.run(rotation('sleep_5,2'), { signal: controller.signal });
    expect(cancelled).toMatchObject({ status: 'cancelled', steps: 0 });
    expect(next.remote.tap).not.toHaveBeenCalled();
    expect(next.remote.releaseAll).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['普攻', 'combat.normal_attack'], ['按住普攻', 'combat.hold_attack'],
    ['战技', 'combat.skill'], ['终结技', 'combat.ult'],
  ])('二重螺旋只在到期时执行配置的%s', async (skill, actionType) => {
    const f = await fixture(dna);
    const result = await f.run(periodic(skill, 0.3), { maxSteps: 2 });
    expect(result.actions.map(({ action }) => action.type)).toEqual([actionType, actionType]);
    expect(result.actions[1].execRes.completedAt - result.actions[0].execRes.completedAt).toBeGreaterThanOrEqual(300);
    expect(result.frames).toBeGreaterThan(3);
    if (skill === '按住普攻') expect(f.remote.click).toHaveBeenCalledWith({ button: 'left', downTimeMs: 300 });
  });

  it('异环将长按映射到同点触控，技能释放后等待新帧确认', async () => {
    const f = await fixture(yihuan, [fighting, fighting, fighting, { ...fighting, skillBar: 0 }, finish]);
    const result = await f.run(combo('l_hold(0.25),skill(0.4)\nl_click'));
    expect(result).toMatchObject({ status: 'completed', steps: 3 });
    expect(f.adb.swipe.mock.calls.map((call) => call[4])).toEqual([250, 400]);
    for (const [x1, y1, x2, y2] of f.adb.swipe.mock.calls) expect([x1, y1]).toEqual([x2, y2]);
    expect(f.adb.tap).toHaveBeenCalledTimes(1);
  });

  it('蓝色星原切人后必须看到目标主控，前台切走立即中止', async () => {
    const f = await fixture(blueStar, [fighting, fighting, fighting, { ...fighting, currentSlot: 1 }, finish]);
    f.adb.foregroundPackage.mockResolvedValueOnce(f.profile.packageName).mockResolvedValue('other.client');
    const result = await f.run(plans(localPlan));
    expect(result).toMatchObject({ status: 'aborted', reason: 'foreground-package-mismatch', frames: 4, steps: 1 });
    expect(f.adb.tap).toHaveBeenCalledTimes(1);
  });
});
