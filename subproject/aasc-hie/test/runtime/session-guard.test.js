import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { VisionPipeline, resolveRoiRect } from '../../src/recognition/vision-pipeline.js';
import { SessionGuard } from '../../src/runtime/session-guard.js';
import { RewardClaimExecutor } from '../../src/runtime/reward-claim-executor.js';
import { GoalOrchestrator } from '../../src/runtime/goal-orchestrator.js';

const makeSolidImage = (width, height, [r, g, b], patch) => {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = 255;
  }
  const image = { width, height, data };
  if (patch) {
    const rect = resolveRoiRect(patch.roi, image);
    for (let y = rect.y; y < rect.y + rect.height; y += 1) {
      for (let x = rect.x; x < rect.x + rect.width; x += 1) {
        const idx = (y * width + x) * 4;
        data[idx] = patch.color[0]; data[idx + 1] = patch.color[1]; data[idx + 2] = patch.color[2];
      }
    }
  }
  return image;
};

const makeBox = (text) => ({
  text,
  score: 0.97,
  points: [{ x: 10, y: 10 }, { x: 110, y: 10 }, { x: 110, y: 30 }, { x: 10, y: 30 }],
});

const loadProfile = async (name) => {
  const path = fileURLToPath(new URL(`../../data/profiles/${name}.profile.json`, import.meta.url));
  return JSON.parse(await readFile(path, 'utf8'));
};

describe('SessionGuard 表驱动会话守护与 GoalOrchestrator 串联', () => {
  it('息屏自动 KEYCODE_WAKEUP 唤醒 → 云排队保活轮询不重启 → 关闭已知无害弹窗 → 进入就绪态', async () => {
    const profile = await loadProfile('cloud-huanta-daily');
    let nowMs = 1000;
    let screenOn = false;
    let wakeups = 0;
    let step = 0;
    const taps = [];
    const sleeps = [];

    const frames = [
      { img: makeSolidImage(160, 90, [40, 50, 60], { roi: [0.1, 0.1, 0.3, 0.3], color: [200, 200, 100] }), text: '当前排队中 前方还有 12 人 预计等待 2 分钟' },
      { img: makeSolidImage(160, 90, [45, 55, 65], { roi: [0.2, 0.2, 0.5, 0.5], color: [220, 180, 120] }), text: '登录赠 每日免费时长 15 分钟' },
      { img: makeSolidImage(160, 90, [50, 60, 70], { roi: [0.4, 0.4, 0.7, 0.7], color: [120, 220, 160] }), text: '幻塔角色主界面 周活跃' },
    ];

    const vision = new VisionPipeline({
      now: () => nowMs,
      frameSource: {
        next: async () => {
          nowMs += 20;
          const idx = Math.min(step, frames.length - 1);
          return { image: frames[idx].img, observedAt: nowMs, source: 'mock' };
        },
      },
      ocrClient: {
        read: async () => {
          const idx = Math.min(step, frames.length - 1);
          return { imageWidth: 160, imageHeight: 90, boxes: [makeBox(frames[idx].text)] };
        },
      },
    });
    const adb = {
      isScreenOn: async () => screenOn,
      wakeup: async () => { wakeups += 1; screenOn = true; },
    };
    const driver = {
      tapPoint: async (pt) => {
        taps.push(pt);
        step += 1;
      },
    };
    const guard = new SessionGuard({
      vision,
      adb,
      driver,
      now: () => nowMs,
      sleep: async (ms) => {
        sleeps.push(ms);
        nowMs += ms;
        if (step === 0 && ms === 25000) step = 1; // 仅在排队轮询后推进到登录赠弹窗
      },
    });

    const result = await guard.ensureReady(profile, { dryRun: false, queuePollMs: 25000 });
    expect(result.status).toBe('ready');
    expect(wakeups).toBe(1);
    expect(taps).toHaveLength(1); // 仅关闭一次无害“登录赠”弹窗，排队期间零点击不重启
    expect(sleeps).toContain(25000);
    expect(result.events.map((e) => e.state)).toEqual(['screen-off', 'cloud-queue', 'known-popup', 'ready']);
  });

  it('认证/付费提示立即 handoff-human，网易云广告遇运行中云游立即停止，黑底红点立即中止', async () => {
    const adProfile = await loadProfile('netease-cloud-ad-time');
    let nowMs = 1000;
    const cases = [
      { text: '登录失效 请重新登录并输入验证码', expectedStatus: 'handoff-human', expectedReason: 'auth-required' },
      { text: '免费时长不足 请购买时长或开通会员', expectedStatus: 'handoff-human', expectedReason: 'paid-prompt' },
      { text: '运行 04:12 继续玩', expectedStatus: 'handoff-human', expectedReason: 'game-session-already-running' },
    ];

    for (const item of cases) {
      const img = makeSolidImage(160, 90, [45, 50, 60]);
      const vision = new VisionPipeline({
        now: () => nowMs,
        frameSource: { next: async () => ({ image: img, observedAt: (nowMs += 10), source: 'mock' }) },
        ocrClient: { read: async () => ({ imageWidth: 160, imageHeight: 90, boxes: [makeBox(item.text)] }) },
      });
      const guard = new SessionGuard({
        vision,
        adb: { isScreenOn: async () => true },
        now: () => nowMs,
        sleep: async (ms) => { nowMs += ms; },
      });
      const res = await guard.ensureReady(adProfile, { dryRun: false });
      expect(res.status).toBe(item.expectedStatus);
      expect(res.reason).toBe(item.expectedReason);
    }

    // 黑底红点异常帧熔断
    const redDot = makeSolidImage(160, 90, [2, 2, 2], { roi: [0.45, 0.45, 0.55, 0.55], color: [240, 15, 15] });
    const vision = new VisionPipeline({
      now: () => nowMs,
      frameSource: { next: async () => ({ image: redDot, observedAt: (nowMs += 10), source: 'mock' }) },
      ocrClient: { read: async () => ({ imageWidth: 160, imageHeight: 90, boxes: [] }) },
    });
    const guard = new SessionGuard({ vision, adb: { isScreenOn: async () => true }, now: () => nowMs });
    const res = await guard.ensureReady(adProfile, { dryRun: false });
    expect(res.status).toBe('abort-handoff');
    expect(res.reason).toBe('red-dot-black');
  });

  it('支持 ADB 二次复停、浏览器云游退回启动页与保留客户端三种退出策略，并与 GoalOrchestrator 串联领奖', async () => {
    const huantaProfile = await loadProfile('cloud-huanta-daily');
    const dnaProfile = await loadProfile('cloud-dna-daily');
    const adProfile = await loadProfile('netease-cloud-ad-time');

    let nowMs = 3000;
    const stopCalls = [];
    const browserTaps = [];
    let scenario = 'mail';
    const at = (text, x, y) => ({ text, score: .99, points: [{ x: x - 1, y: y - 1 }, { x: x + 1, y: y + 1 }] });
    const screen = () => {
      if (scenario === 'mail') return [makeBox('周活跃 邮件 已领取 暂无附件')];
      const pages = scenario === 'huanta'
        ? [[makeBox('退出游戏')], [makeBox('确认退出'), at('确定', 90, 48)], [makeBox('开始游戏 免费时长 95 分钟')]]
        : [[at('云游戏浮标', 3, 14)], [at('退出游戏', 53, 14)], [at('确定返回', 73, 20), at('返回', 66, 52)], [makeBox('开始游戏 免费时长 693 分钟')]];
      return pages[Math.min(browserTaps.length, pages.length - 1)];
    };
    const readyImg = makeSolidImage(160, 90, [40, 50, 60]);

    const vision = new VisionPipeline({
      now: () => nowMs,
      frameSource: { next: async () => ({ image: readyImg, observedAt: (nowMs += 20), source: 'mock' }) },
      ocrClient: {
        read: async () => ({
          imageWidth: 160,
          imageHeight: 90,
          boxes: screen(),
        }),
      },
    });
    const adb = {
      isScreenOn: async () => true,
      forceStopAndVerify: async (pkg, opts) => {
        stopCalls.push({ pkg, opts });
        return { stopped: true, attempts: 2, pid: null, packageStopped: true };
      },
    };
    const driver = { tapPoint: async (pt) => browserTaps.push(pt) };
    const guard = new SessionGuard({ vision, adb, driver, now: () => nowMs, sleep: async (ms) => { nowMs += ms; } });
    const claimer = new RewardClaimExecutor({ vision, driver, now: () => nowMs, sleep: async (ms) => { nowMs += ms; } });
    const orchestrator = new GoalOrchestrator({
      sessionGuard: guard,
      now: () => nowMs,
      contextProvider: async (p) => ({ account: 'mock', accountVerified: true, stateVerified: true, gameId: p.gameId,
        packageName: p.packageName, date: '1970-01-01', remainingMinutes: 101 }),
      rewardClaimer: claimer,
      profiles: { huanta: huantaProfile, dna: dnaProfile, ad: adProfile },
    });

    // 1. GoalOrchestrator 串联 ensureSession + claim_rewards
    const claimRes = await orchestrator.executeGoal({
      kind: 'claim_rewards',
      gameId: 'huanta',
      moduleId: 'mail',
      ensureSession: true,
      constraints: { dryRun: false },
    });
    expect(claimRes.status).toBe('already-claimed');

    // 2. 云幻塔 ADB 强停复查
    expect(browserTaps).toHaveLength(0);
    scenario = 'huanta';
    const stopHuanta = await orchestrator.executeGoal({
      kind: 'shutdown_session',
      gameId: 'huanta',
      constraints: { dryRun: false },
    });
    expect(stopHuanta.status).toBe('completed');
    expect(stopCalls[0].pkg).toBe('com.pwrd.cloud.huanta.laohu');

    // 3. 云二重螺旋三星浏览器退回启动页（不强杀浏览器）
    expect(browserTaps).toHaveLength(2);
    scenario = 'dna';
    browserTaps.length = 0;
    const exitDna = await orchestrator.executeGoal({
      kind: 'shutdown_session',
      gameId: 'dna',
      constraints: { dryRun: false },
    });
    expect(exitDna.status).toBe('completed');
    expect(exitDna.mode).toBe('cloud-exit');
    expect(exitDna.remainingMinutes).toBe(693);
    expect(stopCalls).toHaveLength(1);
    expect(browserTaps).toHaveLength(3);

    // 4. 网易云广告保留客户端
    const keepAd = await orchestrator.executeGoal({
      kind: 'shutdown_session',
      gameId: 'ad',
      constraints: { dryRun: false },
    });
    expect(keepAd.status).toBe('completed');
    expect(keepAd.preserved).toBe(true);
  });
});

// 本轮真实页面文字只用于就绪分类；认证与付费提示仍优先交接，测试不连接设备。
describe('异环 2027-01-01 已核验页面标记', () => {
  it.each([
    ['琳娜 鉴别等级6 都市大亨 环期赏令', 'ready'],
    ['环期任务 每日任务 每日登录1次', 'ready'],
    ['历练奖赏 常规猎人补给', 'ready'],
    ['都市大亨 请输入验证码', 'auth-required'],
    ['环期赏令 用户协议', 'auth-required'],
    ['常规猎人补给 免费时长不足 立即充值', 'paid-prompt'],
    ['云异环 开始游戏 免费时长', 'unknown'],
    ['未知画面', 'unknown'],
  ])('页面 %s 判为 %s', async (text, expected) => {
    const profile = await loadProfile('cloud-yihuan-daily');
    const guard = new SessionGuard({ vision: { readRoiOcr: async () => ({ text, boxes: [] }) } });
    const result = await guard.classifyFrame({ width: 2220, height: 1080 }, profile.session);
    expect(result.state).toBe(expected);
  });
});
