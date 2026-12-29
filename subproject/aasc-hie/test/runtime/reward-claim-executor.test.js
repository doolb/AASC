import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { VisionPipeline, resolveRoiRect } from '../../src/recognition/vision-pipeline.js';
import { ExecutionTraceRecorder, loadReplayTrace } from '../../src/recognition/execution-trace-recorder.js';
import { RewardClaimExecutor } from '../../src/runtime/reward-claim-executor.js';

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

const makeBox = (text, x = 20, y = 20, w = 60, h = 20) => ({
  text,
  score: 0.96,
  points: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]].map(([px, py]) => ({ x: px, y: py })),
});

const loadProfile = async (name) => {
  const path = fileURLToPath(new URL(`../../data/profiles/${name}.profile.json`, import.meta.url));
  return JSON.parse(await readFile(path, 'utf8'));
};

describe('RewardClaimExecutor 通用领奖循环与安全闸门', () => {
  it('完成邮件一键领取、记录获得物品弹窗并屏蔽“删除/购买”危险按钮，同时落盘脱敏证据', async () => {
    const profile = await loadProfile('cloud-yihuan-daily');
    let nowMs = 1000;
    let sceneIdx = 0;
    const taps = [];
    const scenes = [
      // 第 1 帧：同时存在安全的“领取全部”和危险的“删除”与“购买礼包”
      {
        image: makeSolidImage(200, 120, [40, 45, 55], { roi: [0.1, 0.2, 0.3, 0.35], color: [200, 180, 100] }),
        boxes: [makeBox('邮件'), makeBox('删除', 140, 80), makeBox('购买礼包', 120, 40), makeBox('领取全部', 30, 80)],
      },
      // 第 2 帧：点击后出现“获得物品”弹窗
      {
        image: makeSolidImage(200, 120, [50, 55, 65], { roi: [0.25, 0.25, 0.75, 0.75], color: [230, 220, 190] }),
        boxes: [makeBox('获得物品 红色骰子x5', 40, 40)],
      },
      // 第 3 帧：关闭弹窗后显示“已领取”和危险的“删除”
      {
        image: makeSolidImage(200, 120, [35, 40, 50], { roi: [0.1, 0.1, 0.2, 0.2], color: [90, 95, 110] }),
        boxes: [makeBox('删除', 140, 80), makeBox('已领取 暂无附件', 40, 50)],
      },
    ];

    const vision = new VisionPipeline({
      now: () => nowMs,
      frameSource: {
        next: async () => {
          nowMs += 20;
          const scene = scenes[Math.min(sceneIdx, scenes.length - 1)];
          return { image: scene.image, observedAt: nowMs, source: 'mock' };
        },
      },
      ocrClient: {
        read: async () => ({
          imageWidth: 200,
          imageHeight: 120,
          boxes: scenes[Math.min(sceneIdx, scenes.length - 1)].boxes,
        }),
      },
    });
    const driver = {
      tapPoint: async (pt) => {
        taps.push(pt);
        sceneIdx = Math.min(sceneIdx + 1, scenes.length - 1);
      },
    };
    const rootDir = await mkdtemp(join(tmpdir(), 'aasc-reward-trace-'));
    try {
      const recorder = new ExecutionTraceRecorder({ outputRoot: rootDir, now: () => nowMs });
      const trace = await recorder.beginSession({ kind: 'claim_rewards', gameId: 'yihuan', moduleId: 'mail' }, {
        redactionPolicy: profile.screenshotExport,
      });
      const claimer = new RewardClaimExecutor({
        vision,
        driver,
        now: () => nowMs,
        sleep: async (ms) => { nowMs += ms; },
      });

      const report = await claimer.claimModule(profile, 'mail', { dryRun: false }, trace);
      await trace.finalize({ status: report.status });

      expect(report.status).toBe('completed');
      expect(taps).toHaveLength(2); // 一次“领取全部” + 一次关闭弹窗
      expect(report.claimedRecords.map((r) => r.kind)).toEqual(['confirmed']);
      expect(report.claimedCount).toBe(1);
      expect(report.claimedRecords[0].evidence).toBe('popup');
      expect(report.claimedRecords[0].label).toBe('领取全部');
      expect(report.blockedTargets.some((b) => b.label === '删除')).toBe(true);
      expect(report.blockedTargets.some((b) => b.label === '购买礼包')).toBe(true);
      expect(report.summary.alreadyClaimed).toBe(true);

      const replayed = await loadReplayTrace(trace.dir);
      expect(replayed.trace.summary.status).toBe('completed');
      expect(replayed.frames.length).toBeGreaterThanOrEqual(3);
      expect(replayed.trace.records.filter((r) => r.screenshot).every((r) => r.screenshot.status === 'redacted')).toBe(true);
    } finally {
      await rm(rootDir, { recursive: true, force: true });
    }
  });

  it('支持探索指南高亮礼物色带判定，且默认 dryRun=true 不下发点击', async () => {
    const profile = await loadProfile('cloud-yihuan-daily');
    let nowMs = 5000;
    const taps = [];
    // 在 explore_guide_daily.glowTargets[0].roi 中填充蓝白待领像素，粉色现在按反例处理
    const glowImg = makeSolidImage(200, 120, [30, 35, 45], {
      roi: profile.rewardModules.explore_guide_daily.glowTargets[0].roi,
      color: [42, 165, 245],
    });
    const vision = new VisionPipeline({
      now: () => nowMs,
      frameSource: { next: async () => ({ image: glowImg, observedAt: (nowMs += 10), source: 'mock' }) },
      ocrClient: { read: async () => ({ imageWidth: 200, imageHeight: 120, boxes: [makeBox('活跃度 70/100', 30, 15)] }) },
    });
    const claimer = new RewardClaimExecutor({
      vision,
      driver: { tapPoint: async (pt) => taps.push(pt) },
      now: () => nowMs,
      sleep: async (ms) => { nowMs += ms; },
    });

    const report = await claimer.claimModule(profile, 'explore_guide_daily'); // 默认 dryRun=true
    expect(report.status).toBe('dry-run');
    expect(taps).toHaveLength(0);
    expect(report.plannedTargets[0].source).toBe('glow');
    expect(report.summary.progress).toEqual({ current: 70, target: 100 });
  });

  it('支持多标签页切换（环期赠礼 -> 集市分福）并在遇到黑底红点异常帧时立即中止', async () => {
    const profile = await loadProfile('cloud-yihuan-daily');
    let nowMs = 8000;
    let tabIdx = 0;
    const taps = [];
    const redDotBlack = makeSolidImage(200, 120, [2, 2, 2], { roi: [0.45, 0.45, 0.55, 0.55], color: [230, 20, 20] });
    const tab1Img = makeSolidImage(200, 120, [40, 45, 55], { roi: [0.1, 0.1, 0.3, 0.3], color: [100, 110, 120] });

    const vision = new VisionPipeline({
      now: () => nowMs,
      frameSource: {
        next: async () => ({
          image: tabIdx === 0 ? tab1Img : redDotBlack,
          observedAt: (nowMs += 15),
          source: 'mock',
        }),
      },
      ocrClient: {
        read: async () => ({ imageWidth: 200, imageHeight: 120, boxes: [makeBox('环期赠礼 已领取', 40, 40), makeBox('集市分福', 10, 36, 20, 18)] }),
      },
    });
    const claimer = new RewardClaimExecutor({
      vision,
      driver: {
        tapPoint: async (pt) => {
          taps.push(pt);
          tabIdx += 1;
        },
      },
      now: () => nowMs,
      sleep: async (ms) => { nowMs += ms; },
    });

    const report = await claimer.claimModule(profile, 'activity_gifts', { dryRun: false });
    expect(report.status).toBe('aborted');
    expect(report.reason).toBe('red-dot-black');
    expect(taps).toHaveLength(1); // 切到第二个标签后立即被黑底红点熔断
  });
});
