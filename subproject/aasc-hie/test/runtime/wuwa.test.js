import { expect, it, vi } from 'vitest';
import { OcrClient } from '../../src/recognition/ocr-client.js';
import { VisionPipeline } from '../../src/recognition/vision-pipeline.js';
import { WuwaSensor } from '../../src/recognition/wuwa-sensor.js';
import { createDailyRuntime } from '../../src/runtime/daily-runtime.js';
import { createWuwaStrategy } from '../../src/computation/combat/wuwa-strategy.js';
import { loadNativeCombatProfile } from '../../src/runtime/native-combat.js';

const context = { date: '2027-01-01', account: 'mock', accountVerified: true, stateVerified: true, gameId: 'wuwa' };
const dungeon = { target: '共鸣强化', category: '模拟领域', budget: 40, cost: 40 };
const route = ['模拟领域 共鸣强化', '共鸣强化 传送', '共鸣强化 开始挑战'];
const enemy = { enemy: true, team: ['2', '3'] };
const battle = [enemy, enemy, '挑战成功'];

// 模拟设备只提供识别结果和传输记录，实际经过配置、互斥、感知、动作分派及任务状态机。
async function host(frames, overrides = {}) {
  let time = Date.UTC(2027, 0, 1, 4);
  let seq = 0;
  const remote = { tap: vi.fn(), click: vi.fn(), releaseAll: vi.fn() };
  const journal = { lookup: vi.fn(async () => null), ticket: vi.fn(() => ({})), reserve: vi.fn(async () => ({})), finish: vi.fn() };
  const vision = {
    ocrClient: {},
    captureFresh: async () => {
      const frame = frames[seq] ?? frames.at(-1);
      return { width: 1280, height: 720, capturedAt: time, frameSeq: ++seq, anomaly: 'none',
        ...(typeof frame === 'string' ? { text: frame } : frame) };
    },
    readRoiOcr: async (packet, roi) => {
      const text = roi[0] === .89 ? packet.team.join(' ') : packet.text ?? '';
      return { text, boxes: text.split(' ').map((word, i) => ({ text: word, score: 1,
        bounds: { x: i * 100, y: 300, width: 90, height: 30 } })) };
    },
    findColorRectangles: packet => packet.enemy ? [{}] : [],
    measureColorRatio: (packet, roi) => ({ ratio: Number(packet.ready === roi[0]) }),
  };
  const runtime = await createDailyRuntime({ remote, vision, journal, now: () => time,
    sleep: async ms => { time += ms; }, ...overrides });
  const run = (kind, plan = {}, extra = {}) => runtime.executeGoal({ profileId: 'wuwa-pc-daily',
    kind, context, constraints: { dryRun: false, ...plan }, ...extra });
  return { run, remote, journal, vision };
}

it('三人队伍按解放、声骸、技能与普通攻击映射输入，结算松键', async () => {
  const ready = [.947, .947, .82, .886, 0].map(value => ({ ...enemy, ready: value }));
  const { run, remote } = await host([...ready, '挑战成功']);
  expect(await run('run_combat', {}, { profileId: 'wuwa-pc-combat' })).toMatchObject({ status: 'completed' });
  expect(remote.tap.mock.calls.map(row => row[0])).toEqual([82, 81, 69]);
  expect(remote.click).toHaveBeenCalledTimes(1);
  expect(remote.releaseAll).toHaveBeenCalled();
});

it('有敌人但无法确定队伍时不发送动作，预览不释放按键', async () => {
  const { run, remote } = await host([{ ...enemy, team: ['1', '1'] }]);
  expect(await run('run_combat', { dryRun: true })).toMatchObject({ status: 'dry-run', steps: 0 });
  expect(remote.releaseAll).not.toHaveBeenCalled();
});

it('驻场期满，优先切换可用的后台槽位', async () => {
  const config = await loadNativeCombatProfile('wuwa-pc-combat');
  const strategy = createWuwaStrategy(config.strategyConfig);
  const slots = config.roles.map((role, index) => ({ index, role, alive: true, lastSwitchInAt: 0 }));
  const state = { currentSlot: 0, slots, onSwitchCooldown: i => i === 2 };
  const clock = { now: () => 9000, elapsedSince: () => 9000 };
  expect(strategy.decide({}, state, clock)).toMatchObject({ type: 'combat.switch_char', slot: 1 });
});

it('从大世界打开指南，只读停在首步，领取后复核', async () => {
  const { run, remote } = await host(['特征码', '特征码', '活跃度 100 一键领取', '活跃度 100 全部已领取']);
  expect(await run('wuwa_daily', {}, { constraints: {} })).toMatchObject({ status: 'dry-run', reason: 'open-guide' });
  expect(remote.tap).not.toHaveBeenCalled();
  expect(await run('wuwa_daily')).toMatchObject({ status: 'completed', spent: 0 });
  expect(remote.tap.mock.calls[0][0]).toBe(112);
  expect(remote.click).toHaveBeenCalledTimes(1);
});

it('定额副本与日常联动，核对扣费并退出', async () => {
  const { run, journal } = await host([...route, ...battle, '共鸣强化 结晶波片120/240 消耗40结晶波片 领取奖励',
    '获得奖励 结晶波片80/240 返回大世界', '活跃度 100 一键领取', '活跃度 100 全部已领取']);
  expect(await run('wuwa_daily', dungeon)).toMatchObject({ status: 'completed', spent: 40, rounds: 1 });
  expect(journal.finish).toHaveBeenCalledWith({}, {}, 'completed');
});

it('没有预算、重复提交和扣费差异都停止', async () => {
  const frames = [...route, ...battle, '共鸣强化 结晶波片120/240 消耗40结晶波片 领取奖励', '领取成功 结晶波片40/240'];
  const { run, journal } = await host(frames);
  expect(await run('wuwa_stamina', { ...dungeon, budget: 0 })).toMatchObject({ status: 'blocked' });
  expect(await run('wuwa_stamina', dungeon)).toMatchObject({ status: 'uncertain', spent: 0 });
  expect(journal.finish).toHaveBeenCalledWith({}, {}, 'uncertain');
  const retry = await host(frames);
  retry.journal.reserve.mockResolvedValue(null);
  expect(await retry.run('wuwa_stamina', dungeon)).toMatchObject({ reason: 'wuwa-duplicate-claim' });
  expect(retry.remote.click).toHaveBeenCalledTimes(4);
});

it('按指定首领两轮吸收，必须看到吸收回执', async () => {
  const one = ['强敌讨伐 无冠者', '无冠者 传送', '无冠者 距离3米', '无冠者 Lv.90', ...battle, 'F 吸收', '获得声骸'];
  const { run, remote } = await host([...one, ...one]);
  expect(await run('wuwa_echo', { category: '强敌讨伐', target: '无冠者', rounds: 2 }))
    .toMatchObject({ status: 'completed', rounds: 2 });
  expect(remote.tap.mock.calls.map(row => row[0])).toEqual([87, 70, 87, 70]);
});

it('重复按钮、购买、取消或错误宿主均无输入', async () => {
  const { run, remote } = await host(['活跃度 100 一键领取 一键领取', '活跃度 100 购买 一键领取']);
  expect(await run('wuwa_daily')).toMatchObject({ reason: 'wuwa-button-ambiguous' });
  expect(await run('wuwa_daily')).toMatchObject({ reason: 'wuwa-unsafe-screen' });
  expect(await run('wuwa_daily', {}, { signal: AbortSignal.abort() })).toMatchObject({ status: 'cancelled' });
  expect(await run('wuwa_daily', {}, { profileId: 'endfield-pc-daily' })).toMatchObject({ status: 'blocked' });
  expect(remote.click).not.toHaveBeenCalled();
});

it('脱战后没有吸收证据不算成功，不能继续下一轮', async () => {
  const { run, remote } = await host(['强敌讨伐 无冠者', '无冠者 传送', '无冠者 Lv.90', enemy, enemy, '特征码']);
  expect(await run('wuwa_echo', { category: '强敌讨伐', target: '无冠者', rounds: 2 }))
    .toMatchObject({ status: 'uncertain', reason: 'wuwa-echo-missing', rounds: 0 });
  expect(remote.tap).not.toHaveBeenCalled();
});

it('异常帧和等待超时禁止点击，已有扣费记录禁止进本', async () => {
  const bad = await host([{ anomaly: 'black' }]);
  expect(await bad.run('wuwa_daily')).toMatchObject({ reason: 'wuwa-invalid-frame' });
  const empty = await host(['']);
  expect(await empty.run('wuwa_daily')).toMatchObject({ reason: 'wuwa-world-unverified' });
  const duplicate = await host(route);
  duplicate.journal.lookup.mockResolvedValue({ status: 'pending' });
  expect(await duplicate.run('wuwa_stamina', dungeon)).toMatchObject({ reason: 'wuwa-duplicate-claim' });
  expect(duplicate.remote.click).not.toHaveBeenCalled();
});

it('切号和识别中取消都在输入前中止', async () => {
  const changed = await host(['活跃度 100 一键领取'], {
    contextProvider: vi.fn().mockResolvedValueOnce(context).mockResolvedValue({ ...context, account: 'another' }),
  });
  expect(await changed.run('wuwa_daily')).toMatchObject({ reason: 'session-identity-changed' });
  expect(changed.remote.click).not.toHaveBeenCalled();
  const abort = new AbortController();
  const current = await host(['特征码']);
  current.vision.readRoiOcr = async () => { abort.abort(); return { text: '特征码' }; };
  expect(await current.run('wuwa_daily', {}, { signal: abort.signal })).toMatchObject({ status: 'cancelled' });
  expect(current.remote.tap).not.toHaveBeenCalled();
});

it('队伍裁剪通过真实 OCR 参数校验，后台 1 和 3 对应第二位主控', async () => {
  const profile = await loadNativeCombatProfile('wuwa-pc-combat');
  // 只替换网络传输，避免模拟识别结果跳过 OcrClient 的尺寸校验。
  const requested = [];
  const ocrClient = new OcrClient({
    request: async (_url, body) => {
      requested.push(JSON.parse(body).shortSide);
      const boxes = requested.length === 1 ? [] : ['1', '3'].map(text => ({ text, score: .98 }));
      return { statusCode: 200, body: JSON.stringify({ boxes }) };
    },
  });
  const vision = new VisionPipeline({ ocrClient });
  const image = { width: 640, height: 360, data: Buffer.alloc(640 * 360 * 4, 255) };
  // 构造符合检测规则的红色血条，确保测试走到队伍数字读取分支。
  for (let y = 54; y < 58; y++) {
    for (let x = 280; x < 360; x++) image.data.writeUInt32BE(0xff0000ff, (y * image.width + x) * 4);
  }
  const obs = await new WuwaSensor(vision).observe(vision.normalizeFrame({ image }), profile);
  expect(requested).toEqual([320, 256]);
  expect(obs).toMatchObject({ enemyPresent: true, currentSlot: 1 });
});
