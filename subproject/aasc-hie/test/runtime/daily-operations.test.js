import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { createDailyRuntime, ProfileRegistry, SafeIncrementExecutor } from '../../src/index.js';
import { parseFreeMinutes } from '../../src/runtime/cloud-exit.js';
import { SessionGuard } from '../../src/runtime/session-guard.js';

const registry = await ProfileRegistry.load();
const select = (gameId) => registry.resolve({ gameId, platform: 'android-adb' });
const at = (text, x, y) => ({ text, bounds: { x: x * 1000 - 10, y: y * 500 - 6, width: 20, height: 12 }, score: .99 });
const ocr = (text, boxes = []) => ({ text: [text, ...boxes.map((b) => b.text)].join(' '), boxes });
const context = (profile) => ({ account: 'mock', accountVerified: true, date: '2026-12-29', remainingMinutes: 200,
  stateVerified: true, gameId: profile.gameId, packageName: profile.packageName });
const initial = Date.parse('2026-12-29T05:00:00Z');
let journalDir;
beforeEach(async () => { journalDir = await mkdtemp(join(tmpdir(), 'daily-ops-')); });
afterEach(async () => { await rm(journalDir, { force: true, recursive: true }); });

// OCR 按区域独立返回，输入才会推进模拟画面。未注入任何手机客户端。
function simulation(profile, operation, pages) {
  const spec = profile.increments?.[operation];
  let index = 0;
  let seq = 0;
  let now = initial;
  const driver = { tapPoint: vi.fn(async () => { index += 1; }), scrollStep: vi.fn() };
  const vision = {
    captureFresh: async () => ({
      width: 1000, height: 500, anomaly: 'none', frameSeq: ++seq, capturedAt: ++now,
      image: { width: 1000, height: 500, data: new Uint8Array(1000 * 500 * 4) },
    }),
    readRoiOcr: async (packet, roi) => {
      const page = pages[Math.min(index, pages.length - 1)];
      if (page.read) return page.read(roi);
      if (spec && roi === spec.previewValueRoi) return ocr(page.preview ?? '');
      if (spec && roi === spec.costRoi) return ocr(page.cost ?? '');
      if (spec && roi === spec.resultVerifyRoi) return ocr(page.result ?? page.text);
      return ocr(page.text, page.boxes);
    },
  };
  const options = { registry, driver, vision, journalDir, now: () => now, sleep: async (ms) => { now += ms; } };
  const run = (before, extra = {}) => new SafeIncrementExecutor(options).execute(profile, before, {
    operation, context: context(profile), dryRun: false, ...extra,
  });
  return { options, driver, run };
}

describe('日常数量控制与消费恢复', () => {
  it('幻塔任意默认次数经最小按钮变为一次，扣30活力才算完成，再启动不重提', async () => {
    const panel = { text: '次元历练 难度1', boxes: [at('代理战斗', .32, .60)] };
    const { driver, run } = simulation(select('huanta'), 'proxy_battle', [
      { ...panel, preview: '9', cost: '活力 100/270' }, { ...panel, preview: '1', cost: '活力 100/30' },
      { text: '代理完成 活力70' },
    ]);
    expect((await run({ balance: 100 })).status).toBe('completed');
    expect(driver.tapPoint.mock.calls[0][0]).toMatchObject({ x: .48, y: .47 });
    expect((await run({ balance: 70 })).status).toBe('already-completed');
    expect(driver.tapPoint).toHaveBeenCalledTimes(2);
  });

  it('米娅可品尝次数必须减少一次，单独出现获得无效', async () => {
    const { run, driver } = simulation(select('huanta'), 'mia_kitchen', [
      { text: '米娅私厨', preview: '剩余1', boxes: [at('品尝', .89, .84)] }, { text: '获得物品 剩余1' },
    ]);
    expect((await run({ remaining: 1 })).status).toBe('uncertain');
    expect((await run({ remaining: 1 })).status).toBe('uncertain');
    expect(driver.tapPoint).toHaveBeenCalledTimes(1);
  });

  it('米娅按当前次数逐笔验证，重放同一基线不品尝，次数归零后只核对', async () => {
    const pages = [2, 1, 0].map((remaining) => ({
      text: '米娅私厨 剩余次数' + remaining, preview: '剩余次数' + remaining, boxes: [at('品尝', .89, .84)],
    }));
    const { run, driver } = simulation(select('huanta'), 'mia_kitchen', pages);
    expect((await run({ remaining: 2 })).status).toBe('completed');
    expect((await run({ remaining: 2 })).status).toBe('already-completed');
    expect(driver.tapPoint).toHaveBeenCalledTimes(1);
    expect((await run({ remaining: 1 })).status).toBe('completed');
    expect((await run({ remaining: 0 })).status).toBe('already-completed');
    expect(driver.tapPoint).toHaveBeenCalledTimes(2);
  });

  it('米娅上一次中断时，新次数仅用于复核，不能直接开启下一笔', async () => {
    const profile = select('huanta');
    const first = simulation(profile, 'mia_kitchen', [{
      text: '米娅私厨', preview: '剩余次数2', boxes: [at('品尝', .89, .84)],
    }]);
    first.driver.tapPoint.mockRejectedValueOnce(new Error('disconnected'));
    expect((await first.run({ remaining: 2 })).status).toBe('uncertain');
    const next = simulation(profile, 'mia_kitchen', [{
      text: '米娅私厨 剩余次数1', preview: '剩余次数1', boxes: [at('品尝', .89, .84)],
    }]);
    expect((await next.run({ remaining: 1 })).status).toBe('already-completed');
    expect(next.driver.tapPoint).not.toHaveBeenCalled();
  });

  it('终末地芽针粉末制作一份得二，并发调用只提交一次', async () => {
    const { run, driver } = simulation(select('endfield'), 'craft', [
      { text: '简易制作 芽针粉末', preview: '份数1', cost: '芽针 104/1', boxes: [at('制作', .8, .91)] },
      { text: '制作成功 芽针粉末×2' },
    ]);
    const before = { name: '芽针粉末', stock: 94 };
    const results = await Promise.all([run(before), run(before)]);
    expect(results.some((r) => r.status === 'completed')).toBe(true);
    expect(driver.tapPoint).toHaveBeenCalledTimes(1);
    expect((await run(before)).status).toBe('already-completed');
    expect(driver.tapPoint).toHaveBeenCalledTimes(1);
  });

  it('暖暖只执行4次注入，精确验证160能量，委托20小时还需队列变化', async () => {
    const profile = select('infinity-nikki');
    const { run, driver } = simulation(profile, 'quick_challenge', [
      ...[1, 2, 3, 4].map((n) => ({ text: '爆裂', boxes: [at('注入', .60, .70)], preview: String(n), cost: '能量 350/' + (40 * n) })),
      { text: '挑战完成 能量190' },
    ]);
    expect((await run({ balance: 350 }, { exactDelta: 1 })).reason).toBe('constraint-mismatch');
    expect((await run({ balance: 350 })).status).toBe('completed');
    expect(driver.tapPoint).toHaveBeenCalledTimes(4);
    const base = { text: '美鸭梨挖掘 小绵菊 1/4', cost: '噗灵 10000/1000', boxes: [at('20小时', .58, .55), at('再次挖掘', .59, .81)] };
    const dig = simulation(profile, 'dig_commission', [
      { ...base, preview: '已选4小时 12小时 20小时' },
      { ...base, preview: '4小时 12小时 已选20小时' },
      { text: '小绵菊 挖掘中 19:59:58 2/4' },
    ]);
    expect((await dig.run({ name: '小绵菊', queueCount: 1, queueCapacity: 4 })).status).toBe('completed');
    expect(dig.driver.tapPoint).toHaveBeenCalledTimes(2);
  });

  it('异环核对手动补货、时长、普通方斯与独立送货确认，支持浮动费用', async () => {
    const base = { text: '一咖舍 自动补货已关闭', cost: '普通方斯 1200/865', boxes: [at('24小时', .35, .81), at('补货', .70, .82)] };
    const { driver, run } = simulation(select('yihuan'), 'restock', [
      { ...base, preview: '已选4小时 24小时 72小时' }, { ...base, preview: '4小时 已选24小时 72小时' },
      { text: '送货 普通方斯 1200/865', boxes: [at('确认', .60, .68)] },
      { text: '补货成功 剩余 23:59:59' },
    ]);
    expect((await run({ name: '一咖舍' })).status).toBe('completed');
    expect(driver.tapPoint).toHaveBeenCalledTimes(3);
  });

  it.each([
    ['4小时 24小时 72小时', '普通方斯 1200/940', '自动补货关闭'],
    ['24小时', '普通方斯 1200/940', '自动补货已开启'],
    ['24小时', '普通方斯 400/940', '自动补货关闭'],
    ['24小时', '高级方斯 1200/940', '自动补货关闭'],
    ['24小时', '', '自动补货关闭'],
  ])('异环拒绝缺失或冲突的资料 %s %s %s', async (preview, cost, mode) => {
    const { run, driver } = simulation(select('yihuan'), 'restock', [
      { text: '一咖舍 ' + mode, cost, preview, boxes: [at('补货', .70, .82)] },
    ]);
    expect(['skipped', 'blocked']).toContain((await run({ name: '一咖舍' })).status);
    expect(driver.tapPoint).not.toHaveBeenCalled();
  });
});

describe('角色、装备与奇波的单级闸门', () => {
  const profile = select('blue-star');
  const char = profile.details.character;
  const item = profile.details.lingzi;
  const operator = { entityType: 'character', name: '兰香子' };
  const goal = { gameId: profile.gameId, context: context(profile), constraints: { dryRun: false } };
  const list = { text: '角色', boxes: [at('兰香子', .10, .33)] };
  const owner = { read: (roi) => {
    if (roi === char.nameRoi) return ocr('兰香子');
    if (roi === char.levelRoi) return ocr('Lv.19 20/240');
    if (roi === char.extraFields[0].roi) return ocr('', [at('来者何人', .77, .39)]);
    return ocr('兰香子 等级19');
  } };
  const equipped = (name) => ({ read: (roi) => {
    if (roi === item.nameRoi) return ocr('来者何人');
    if (roi === item.levelRoi) return ocr('18/50');
    if (roi === item.extraFields[0].roi) return ocr(name);
    return ocr('来者何人', [at('灵子强化', .8, .8)]);
  } });
  const lingzi = { ...goal, kind: 'upgrade_equipped_once', ownerTarget: operator, itemTarget: { name: '来者何人' }, equippedType: 'lingzi' };
  const panel = (name, level, count, title, verb) => ({
    text: name + ' ' + title, preview: level, cost: '普通星脉结晶 21/' + count + ' 银币 999/' + (count * 20),
    boxes: [at('普通星脉结晶', .6, .5), at(verb, .8, .91)],
  });

  it('兰香子加三枚才有一级，拒绝角色错名与多升一级', async () => {
    const pages = [list, owner, ...[0, 1, 2, 3].map((n) => panel('兰香子', n < 3 ? '19→19' : '19→20', n, '角色升级', '升级')),
      { text: '兰香子 Lv.20 80/650', result: 'Lv.20 80/650' }];
    const { options, driver } = simulation(profile, 'level_up', pages);
    const runtime = await createDailyRuntime(options);
    const request = { ...goal, kind: 'upgrade_entity_once', target: operator };
    expect((await runtime.executeGoal({ ...request, target: { ...operator, name: '其他' } })).status).toBe('blocked');
    expect((await runtime.executeGoal({ ...request, constraints: { dryRun: false, exactLevelDelta: 2 } })).status).toBe('blocked');
    expect(driver.tapPoint).not.toHaveBeenCalled();
    expect(await runtime.executeGoal(request)).toMatchObject({ status: 'completed', after: { value: 20 } });
    expect(driver.tapPoint).toHaveBeenCalledTimes(6);
  });

  it('来者何人从持有人进入，选材和强化分开，预览加一才允许提交', async () => {
    const { options, driver } = simulation(profile, 'lingzi_level_up', [
      list, owner, equipped('兰香子'), panel('来者何人', '18→18', 1, '选择材料', '确认选择'),
      panel('来者何人', '18→19', 2, '选择材料', '确认选择'), panel('来者何人', '18→19', 2, '灵子强化', '强化'),
      { text: '来者何人 19/50 装备中', result: '19/50' },
    ]);
    const runtime = await createDailyRuntime(options);
    expect(await runtime.executeGoal(lingzi)).toMatchObject({
      status: 'completed', owner: { name: '兰香子' }, item: { name: '来者何人', ownerMatched: true }, after: { value: 19 },
    });
    expect(driver.tapPoint).toHaveBeenCalledTimes(6);
  });

  it.each([
    ['另一个角色', '灵子强化', '18→19', 'equipped-item-mismatch'],
    ['兰香子', '材料说明', '18→19', 'forbidden-resource-or-panel'],
    ['兰香子', '灵子强化', '18→20', 'adjustment-not-verified'],
    ['兰香子', '灵子强化', '19→20', 'preview-delta-unreadable'],
  ])('拒绝错误持有人、说明层、超量及基线冲突 %s %s %s', async (name, page, preview, reason) => {
    const { options, driver } = simulation(profile, 'lingzi_level_up', [
      list, owner, equipped(name), panel('来者何人', preview, 2, page, '强化'),
    ]);
    const runtime = await createDailyRuntime(options);
    expect((await runtime.executeGoal(lingzi)).reason).toBe(reason);
    expect(driver.tapPoint).toHaveBeenCalledTimes(name === '兰香子' ? 3 : 2);
  });

  it('奇波从首行模板候选进入详情，仅用淡味星语果，禁用未知步长滚动', async () => {
    const { options, driver } = simulation(profile, 'kibo_feed', [
      { text: '奇波列表', boxes: [] },
      { read: (roi) => roi === profile.details.kibo.nameRoi ? ocr('苗鸡') : ocr('苗鸡 Lv.20 19/270', [at('前往喂食', .64, .8)]) },
      { text: '苗鸡 喂食', preview: '20→21', cost: '淡味星语果 114/3', boxes: [at('喂食', .82, .93)] },
      { text: '苗鸡 等级21', result: '21级 49/300' },
    ]);
    options.vision.matchRoiMany = vi.fn(async () => [{ matched: true, score: .98, rect: { x: 190, y: 65, width: 24, height: 20 } }]);
    const runtime = await createDailyRuntime(options);
    const target = { entityType: 'kibo', name: '苗鸡', avatarTemplate: { buffer: Buffer.from('mock') } };
    expect((await runtime.executeGoal({ ...goal, kind: 'upgrade_entity_once', target })).status).toBe('completed');
    expect(driver.tapPoint).toHaveBeenCalledTimes(3);
    expect(driver.scrollStep).not.toHaveBeenCalled();
  });

  it('艾尔黛拉属于上一次临时授权，不成为祀满级后的自动选择', async () => {
    const ef = select('endfield');
    const { options, driver } = simulation(ef, 'weapon_level_up', []);
    const runtime = await createDailyRuntime(options);
    const result = await runtime.executeGoal({
      kind: 'upgrade_equipped_once', profileId: ef.id, context: context(ef), constraints: { dryRun: false },
      ownerTarget: { name: '艾尔黛拉', entityType: 'operator' }, equippedType: 'weapon', itemTarget: { name: '沧溟星梦' },
    });
    expect(result.reason).toBe('unexpected-daily-target');
    expect(driver.tapPoint).not.toHaveBeenCalled();
  });
});

describe('会话与领奖证据', () => {
  it('异环高档礼物即使有蓝色和文字也只观察，未定位的文字不能作为按钮', async () => {
    const profile = select('yihuan');
    const { options, driver } = simulation(profile, null, [{
      text: '探索指南 日活跃 100',
      boxes: [at('领取', .719, .195), at('可领取', .839, .195), { ...at('领取', .33, .5), points: [] }],
    }]);
    const gifts = profile.rewardModules.explore_guide_daily.glowTargets;
    options.vision.measureColorRatio = (_frame, roi, color) => {
      const gift = gifts.find((g) => g.roi === roi);
      return { rect: { x: 50, y: 50, width: 10, height: 12 },
        ratio: gift.observeOnly === (color === gift.color) ? .21 : 0 };
    };
    const runtime = await createDailyRuntime(options);
    const result = await runtime.executeGoal({
      kind: 'claim_rewards', profileId: profile.id, context: context(profile), moduleId: 'explore_guide_daily',
      constraints: { dryRun: false },
    });
    expect(result).toMatchObject({ status: 'uncertain', claimedCount: 0, reason: 'unverified-section' });
    expect(result.gifts.map((g) => g.state)).toEqual(['claimed', 'claimed', 'claimed', 'claimable', 'claimable']);
    expect(driver.tapPoint).not.toHaveBeenCalled();
  });

  it('账号、日期或前台不符均阻断；登录协议不作同意', async () => {
    const profile = select('dna');
    const { options, driver } = simulation(profile, null, [{ text: '用户协议 请同意后继续 备忘手记' }]);
    const runtime = await createDailyRuntime(options);
    for (const patch of [{ stateVerified: false }, { accountVerified: false }, { date: '2026-12-28' }, { packageName: 'other' }, { remainingMinutes: null }]) {
      const result = await runtime.executeGoal({
        gameId: 'dna', kind: 'claim_rewards', moduleId: 'memo_notes', constraints: { dryRun: false },
        context: { ...context(profile), ...patch },
      });
      expect(result.status).toBe('blocked');
    }
    expect((await runtime.executeGoal({ gameId: 'dna', kind: 'ensure_session' })).status).toBe('handoff-human');
    expect(driver.tapPoint).not.toHaveBeenCalled();
  });

  it('未变化的领取按钮只点一次，已有勾选不算新到账', async () => {
    const profile = select('dna');
    const { options, driver } = simulation(profile, null, [
      { text: '备忘手记', boxes: [at('已领取', .2, .2), at('全部领取', .59, .82)] },
    ]);
    const runtime = await createDailyRuntime(options);
    const report = await runtime.executeGoal({
      kind: 'claim_rewards', profileId: profile.id, context: context(profile), moduleId: 'memo_notes', constraints: { dryRun: false },
    });
    expect(report).toMatchObject({ status: 'uncertain', claimedCount: 0, clickCount: 1, claimedRecords: [] });
    expect(driver.tapPoint).toHaveBeenCalledTimes(1);
    expect(runtime.gapQueue.list()[0].reason).toBe('claim-unverified');
  });

  it.each([
    ['备忘手记', '已领取', 'completed', 1],
    ['备忘手记', '全部领取', 'uncertain', 0],
    ['用户协议 备忘手记', '已领取', 'uncertain', 0],
    ['登录失效', '已领取', 'uncertain', 0],
  ])('最后一轮弹窗后只读复核 %s %s', async (text, label, status, claimedCount) => {
    const profile = select('dna');
    const { options, driver } = simulation(profile, null, [
      { text: '备忘手记', boxes: [at('全部领取', .59, .82)] },
      { text: '获得物品' },
      { text, boxes: [at(label, .59, .82)] },
    ]);
    const runtime = await createDailyRuntime(options);
    const result = await runtime.executeGoal({
      kind: 'claim_rewards', profileId: profile.id, context: context(profile), moduleId: 'memo_notes',
      constraints: { dryRun: false, maxRounds: 1 },
    });
    expect(result).toMatchObject({ status, clickCount: 1, claimedCount });
    expect(driver.tapPoint).toHaveBeenCalledTimes(2);
  });

  it('按日历实际卡片领取，不对已勾选、未达、付费或其他日期发起操作', async () => {
    const profile = select('dna');
    const { options, driver } = simulation(profile, null, [
      { text: '漫游巡礼', boxes: [at('已领取', .2, .7), at('未达成', .4, .7), at('今日可领', .63, .7), at('补签', .8, .7)] },
      { text: '漫游巡礼', boxes: [at('已领取', .63, .7), at('回归签到', .82, .80)] },
      { text: '回归签到 已领取', boxes: [] },
    ]);
    const runtime = await createDailyRuntime(options);
    const result = await runtime.executeGoal({
      kind: 'claim_rewards', profileId: profile.id, context: context(profile), moduleId: 'activity_events', constraints: { dryRun: false },
    });
    expect(result).toMatchObject({ status: 'completed', claimedCount: 1 });
    expect(driver.tapPoint.mock.calls.map(([pt]) => pt.x)).toEqual([630, 820]);
  });

  it('官方云关闭后先看到旧余额，延迟至两次一致的新余额才复停', async () => {
    const profile = select('blue-star');
    let reads = 0;
    const { options, driver } = simulation(profile, null, [
      { text: '云菜单', boxes: [at('退出游戏', .16, .24)] },
      { text: '结束串流并关闭云游戏', boxes: [at('确认', .58, .63)] },
      { read: () => ocr('开始游戏 免费时长 ' + (++reads <= 2 ? 207 : 190) + ' 分钟') },
    ]);
    const stop = vi.fn(async () => ({ stopped: true }));
    const guard = new SessionGuard({ ...options, adb: { forceStopAndVerify: stop } });
    expect(await guard.shutdown(profile, { dryRun: false, initialMinutes: 207 })).toMatchObject({
      status: 'completed', remainingMinutes: 190, cloudExitVerified: true, balanceChecks: 4,
    });
    expect(driver.tapPoint).toHaveBeenCalledTimes(2);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(parseFreeMinutes('免费时长 5小时34分 付费时长 10分钟')).toBe(334);
    expect(parseFreeMinutes('手游免费时长22分钟 端游免费时长45分钟', '手游免费时长')).toBe(22);
    expect(parseFreeMinutes('登录赠免费时长15分钟')).toBeNull();
    expect(parseFreeMinutes('免费时长5小时90分钟')).toBeNull();
  });

  it('退出确认含糊时不点击，也不以本地强停代替退出', async () => {
    const profile = select('blue-star');
    const { options, driver } = simulation(profile, null, [
      { text: '菜单', boxes: [at('退出游戏', .18, .28)] },
      { text: '退出登录', boxes: [at('确认', .58, .63)] },
    ]);
    const stop = vi.fn();
    const guard = new SessionGuard({ ...options, adb: { forceStopAndVerify: stop } });
    expect((await guard.shutdown(profile, { dryRun: false })).status).toBe('uncertain');
    expect(driver.tapPoint).toHaveBeenCalledTimes(1);
    expect(stop).not.toHaveBeenCalled();
  });
});

describe('跨目标上下文与失败恢复', () => {
  const ef = select('endfield');
  const recipe = { text: '简易制作 芽针粉末', preview: '份数1', cost: '芽针 104/1', boxes: [at('制作', .8, .91)] };
  const step = { kind: 'craft_exact_count', beforeSnapshot: { name: '芽针粉末', stock: 94 } };

  it('拒绝中途更换游戏或平台的步骤，整组不执行', async () => {
    const { options, driver } = simulation(ef, 'craft', [recipe]);
    const runtime = await createDailyRuntime(options);
    for (const conflict of [{ gameId: 'blue-star' }, { platform: 'windows-vd' }, { profileId: 'cloud-dna-daily' }]) {
      const result = await runtime.executeDaily({
        profileId: ef.id, context: context(ef), constraints: { dryRun: false }, steps: [step, { ...step, ...conflict }],
      });
      expect(result.reason).toBe('mixed-daily-profiles');
    }
    expect(driver.tapPoint).not.toHaveBeenCalled();
  });

  it('读完预览切换账号时，拒绝提交并列出未开始项', async () => {
    const { options, driver } = simulation(ef, 'craft', [recipe]);
    let n = 0;
    const runtime = await createDailyRuntime({ ...options, contextProvider: async () => ({
      ...context(ef), account: ++n > 1 ? 'changed' : 'first',
    }) });
    const report = await runtime.executeDaily({ profileId: ef.id, constraints: { dryRun: false },
      steps: [step, { kind: 'claim_rewards', moduleId: 'mail' }] });
    expect(report.status).toBe('blocked');
    expect(report.summary.steps[0].reason).toBe('context-changed');
    expect(report.summary.pending).toEqual(['claim_rewards']);
    expect(JSON.stringify(report.summary)).not.toContain('first');
    expect(driver.tapPoint).not.toHaveBeenCalled();
  });

  it('提交时断线，重建运行时只读复核明确产量，绝不补点', async () => {
    const { options, driver } = simulation(ef, 'craft', [recipe]);
    driver.tapPoint.mockRejectedValueOnce(new Error('disconnect'));
    const base = { ...step, profileId: ef.id, context: context(ef), constraints: { dryRun: false } };
    expect((await (await createDailyRuntime(options)).executeGoal(base)).status).toBe('uncertain');
    const next = simulation(ef, 'craft', [{ text: '制作成功 芽针粉末×2' }]);
    const runtime = await createDailyRuntime(next.options);
    expect(await runtime.executeGoal(base)).toMatchObject({ status: 'already-completed' });
    expect(next.driver.tapPoint).not.toHaveBeenCalled();
  });

  it('批量默认只读，不被子任务解除，预览停止时不补发退出', async () => {
    const { options, driver } = simulation(ef, 'craft', [recipe]);
    const runtime = await createDailyRuntime(options);
    const result = await runtime.executeDaily({ profileId: ef.id, steps: [
      { ...step, constraints: { dryRun: false } }, { kind: 'claim_rewards', moduleId: 'daily_activity' },
    ] });
    expect(result.summary).toMatchObject({ dryRun: true, status: 'dry-run', pending: ['claim_rewards'] });
    expect(driver.tapPoint).not.toHaveBeenCalled();
  });

  it('未知会话不当成就绪，不执行后续奖励，重复失败自动合并', async () => {
    const { options, driver } = simulation(ef, 'craft', [{ text: '新版本界面' }]);
    const runtime = await createDailyRuntime(options);
    for (let i = 0; i < 2; i += 1) {
      const result = await runtime.executeGoal({ profileId: ef.id, kind: 'claim_rewards', ensureSession: true,
        sessionOptions: { dryRun: false }, moduleId: 'mail' });
      expect(result.status).toBe('handoff-ai');
    }
    expect(runtime.gapQueue.list()).toMatchObject([{ attempts: 2 }]);
    expect(driver.tapPoint).not.toHaveBeenCalled();
  });
});
