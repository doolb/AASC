import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PNG } from 'pngjs';
import { VisionPipeline } from '../../src/recognition/vision-pipeline.js';
import { ExecutionTraceRecorder, loadReplayTrace } from '../../src/recognition/execution-trace-recorder.js';
import { ScrollListTraverser } from '../../src/runtime/scroll-list-traverser.js';
import { EntityLocator, parseLevelPair } from '../../src/runtime/entity-locator.js';
import { SafeIncrementExecutor } from '../../src/runtime/safe-increment-executor.js';
import { GoalOrchestrator } from '../../src/runtime/goal-orchestrator.js';

const loadProfile = async (rel) => JSON.parse(await readFile(fileURLToPath(new URL(`../../data/profiles/${rel}`, import.meta.url)), 'utf8'));

/** 生成带独特视觉纹理的合成帧（不同 seed 产生不同 dHash，并在右下角填入非黑像素验证 UID 脱敏）。 */
const makePageImage = (seed, width = 320, height = 200) => {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      const stripe = ((x + y * 3 + seed * 37) % 97) + 60;
      data[i] = stripe;
      data[i + 1] = (stripe + seed * 19) % 240;
      data[i + 2] = 120;
      data[i + 3] = 255;
    }
  }
  return { width, height, data };
};

describe('MVP-1B 通用日常中层原语（遍历、查找二次核验、单级闸门与脱敏回放）', () => {
  it('ScrollListTraverser 自动判底、去重并在列表重排时支持 reset-scan', async () => {
    let clock = 1000;
    const pages = [
      { img: makePageImage(1), items: [{ stableKey: 'a', label: '任务A' }, { stableKey: 'b', label: '任务B' }] },
      { img: makePageImage(2), items: [{ stableKey: 'b', label: '任务B' }, { stableKey: 'c', label: '任务C' }] },
      { img: makePageImage(2), items: [{ stableKey: 'b', label: '任务B' }, { stableKey: 'c', label: '任务C' }] },
      { img: makePageImage(2), items: [{ stableKey: 'b', label: '任务B' }, { stableKey: 'c', label: '任务C' }] },
    ];
    let idx = 0;
    const scrolls = [];
    const vision = new VisionPipeline({
      frameSource: { next: async () => ({ image: pages[Math.min(idx, pages.length - 1)].img, observedAt: (clock += 600) }) },
      now: () => clock,
    });
    const traverser = new ScrollListTraverser({
      vision,
      now: () => clock,
      sleep: async () => {},
      driver: {
        scrollStep: async (step) => { scrolls.push(step); idx += 1; },
        tapPoint: async () => {},
      },
    });

    const visited = [];
    const res = await traverser.traverse({
      mode: 'vertical-list',
      viewportRoi: [0.1, 0.1, 0.9, 0.9],
      settleMs: 100,
      identicalEndThreshold: 2,
      itemExtractor: async () => pages[Math.min(idx, pages.length - 1)].items,
    }, {
      onBatch: async (_pkt, _all, newItems) => {
        visited.push(...newItems.map((item) => item.label));
        return { action: 'continue' };
      },
    });

    expect(res.status).toBe('reached-end');
    expect(visited).toEqual(['任务A', '任务B', '任务C']);
    expect(scrolls.length).toBeGreaterThanOrEqual(2);
  });

  it('终末地干员“别礼”查找→详情二次核验→只升一级并输出 UID 脱敏回放证据', async () => {
    const profile = await loadProfile('endfield-pc-daily.profile.json');
    const dir = await mkdtemp(join(tmpdir(), 'aasc-endfield-mvp1b-'));
    try {
      let clock = 10_000;
      const frames = [
        { img: makePageImage(11), tag: 'grid-p1' },
        { img: makePageImage(12), tag: 'grid-p2' },
        { img: makePageImage(13), tag: 'detail-bieli' },
        { img: makePageImage(14), tag: 'upgrade-panel-0' },
        { img: makePageImage(15), tag: 'upgrade-panel-1' },
        { img: makePageImage(16), tag: 'after-upgrade' },
      ];
      let fIdx = 0;
      const taps = [];
      const scrolls = [];

      const vision = new VisionPipeline({
        frameSource: {
          next: async () => {
            const cur = frames[Math.min(fIdx, frames.length - 1)];
            clock += 900;
            return { image: cur.img, observedAt: clock, source: cur.tag };
          },
        },
        now: () => clock,
        ocrClient: {
          read: async () => {
            const tag = frames[Math.min(fIdx, frames.length - 1)].tag;
            const table = {
              'grid-p1': [{ text: '秋栗', score: 0.95, points: [{ x: 20, y: 20 }, { x: 60, y: 40 }] }],
              'grid-p2': [{ text: '别礼', score: 0.98, points: [{ x: 30, y: 30 }, { x: 80, y: 50 }] }],
              'detail-bieli': [{ text: '别礼 42/60', score: 0.99, points: [] }],
              'upgrade-panel-0': [{ text: '别礼 42 -> 42 经验材料 20/0 折金票 999/0', score: 0.97, points: [] }],
              'upgrade-panel-1': [{ text: '别礼 42 -> 43 经验材料 20/3 折金票 999/886', score: 0.99, points: [] }, { text: '升级', score: .99, points: [{ x: 101, y: 53 }, { x: 105, y: 56 }] }],
              'after-upgrade': [{ text: '别礼 43/60', score: 0.99, points: [] }],
            };
            return { imageWidth: 120, imageHeight: 60, boxes: table[tag] ?? [] };
          },
        },
      });

      const driver = {
        scrollStep: async (step) => { scrolls.push(step); fIdx += 1; },
        tapPoint: async (pt) => { taps.push(pt); fIdx += 1; },
      };
      const traverser = new ScrollListTraverser({ vision, driver, now: () => clock, sleep: async () => {} });
      const locator = new EntityLocator({ vision, traverser, driver, now: () => clock, sleep: async () => {} });
      const incrementExecutor = new SafeIncrementExecutor({ vision, driver, journalDir: dir, now: () => clock, sleep: async () => {} });
      const traceRecorder = new ExecutionTraceRecorder({ outputRoot: dir });
      const orchestrator = new GoalOrchestrator({
        locator,
        now: () => clock,
        incrementExecutor,
        traceRecorder,
        profiles: { endfield: profile },
      });

      const res = await orchestrator.executeGoal({
        goalId: 'endfield-bieli-up1',
        context: { account: 'test', accountVerified: true, stateVerified: true, gameId: 'endfield', date: '1970-01-01' },
        gameId: 'endfield',
        kind: 'upgrade_entity_once',
        target: { entityType: 'operator', name: '别礼' },
        constraints: { exactLevelDelta: 1, allowBreakthrough: false, dryRun: false },
      });

      expect(res.status).toBe('completed');
      expect(res.target.level).toBe(42);
      expect(res.after.value).toBe(43);
      expect(scrolls).toHaveLength(1);
      expect(taps.length).toBe(4); // 选别礼 -> 进升级页 -> 点"+"1次 -> 点升级
      expect(res.traceDir).toBeTruthy();

      // 验证落盘的脱敏截图右下角 UID 区域已被纯黑不透明遮盖，且可离线回放读取
      const replay = await loadReplayTrace(res.traceDir);
      expect(replay.frames.length).toBeGreaterThanOrEqual(3);
      const png = PNG.sync.read(replay.frames[0].buffer);
      const uidX = Math.floor(0.92 * png.width);
      const uidY = Math.floor(0.98 * png.height);
      const offset = (uidY * png.width + uidX) * 4;
      expect([png.data[offset], png.data[offset + 1], png.data[offset + 2], png.data[offset + 3]]).toEqual([0, 0, 0, 255]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('终末地祀装备武器满级 60/60 拦截不突破；发现禁止词拦截；结果未明返回 uncertain 不盲重试', async ({ onTestFinished }) => {
    const profile = await loadProfile('endfield-pc-daily.profile.json');
    const journalDir = await mkdtemp(join(tmpdir(), 'hie-uncertain-'));
    onTestFinished(() => rm(journalDir, { recursive: true, force: true }));
    const context = { account: 'test', accountVerified: true, stateVerified: true, gameId: 'endfield', date: '1970-01-01' };
    let clock = 5000;
    const taps = [];
    const frames = [makePageImage(21), makePageImage(22), makePageImage(23)];
    let idx = 0;

    const vision = new VisionPipeline({
      frameSource: { next: async () => ({ image: frames[Math.min(idx, frames.length - 1)], observedAt: (clock += 1000) }) },
      now: () => clock,
      ocrClient: {
        read: async () => {
          if (idx === 0) return { imageWidth: 100, imageHeight: 40, boxes: [{ text: '59 -> 60 一键填充 消耗武器', score: 0.99, points: [] }] };
          if (idx === 1) return { imageWidth: 100, imageHeight: 40, boxes: [{ text: '玉中身 58 -> 59 武器经验材料 19/13 折金票 500/200', score: 0.99, points: [] }, { text: '升级', score: .99, points: [{ x: 84, y: 35 }, { x: 89, y: 37 }] }] };
          return { imageWidth: 100, imageHeight: 40, boxes: [{ text: '58/60', score: 0.99, points: [] }] };
        },
      },
    });
    const driver = { tapPoint: async (pt) => { taps.push(pt); idx += 1; } };
    const executor = new SafeIncrementExecutor({ vision, driver, journalDir, now: () => clock, sleep: async () => {} });

    // 1. 满级 60/60 直接跳过，零点击
    const capRes = await executor.execute(profile, { name: '玉中身', entityType: 'weapon', nameMatched: true, ownerMatched: true, level: 60, levelCap: 60, atCap: true }, {
      context, operation: 'weapon_level_up', exactDelta: 1, allowBreakthrough: false, dryRun: false,
    });
    expect(capRes.status).toBe('skipped');
    expect(capRes.reason).toBe('already-at-level-cap');
    expect(taps).toHaveLength(0);

    // 2. 命中禁止词（消耗武器/一键填充）直接阻断，不点击确认升级
    const forbidProfile = { ...profile, increments: { weapon_level_up: { ...profile.increments.weapon_level_up, entryPoint: undefined } } };
    const forbidRes = await executor.execute(forbidProfile, { name: '玉中身', entityType: 'weapon', nameMatched: true, ownerMatched: true, level: 59, levelCap: 60, atCap: false }, {
      context, operation: 'weapon_level_up', exactDelta: 1, dryRun: false,
    });
    expect(forbidRes.status).toBe('blocked');
    expect(forbidRes.reason).toContain('forbidden-resource');
    expect(taps).toHaveLength(0);

    // 3. 提交后数值未变化：返回 uncertain 且仅点击确认 1 次，绝不盲重试
    idx = 1;
    const uncertainRes = await executor.execute(forbidProfile, { name: '玉中身', entityType: 'weapon', nameMatched: true, ownerMatched: true, level: 58, levelCap: 60, atCap: false }, {
      context, operation: 'weapon_level_up', exactDelta: 1, dryRun: false,
    });
    expect(uncertainRes.status).toBe('uncertain');
    expect(uncertainRes.reason).toBe('post-commit-value-unconfirmed');
    expect(taps).toHaveLength(1);
    expect(parseLevelPair('Lv.17/20')).toEqual({ current: 17, cap: 20, atCap: false });
  });

  it('蓝色星原装备查找 dryRun 只返回当前列表候选，零输入', async () => {
    const profile = await loadProfile('cloud-blue-star-daily.profile.json');
    let clock = 1000;
    const tags = ['char-list', 'char-detail', 'lingzi-detail', 'lingzi-up-panel', 'lingzi-up-plus1'];
    let idx = 0;

    const vision = new VisionPipeline({
      frameSource: { next: async () => ({ image: makePageImage(30 + idx), observedAt: (clock += 1000) }) },
      now: () => clock,
      ocrClient: {
        read: async () => {
          const tag = tags[Math.min(idx, tags.length - 1)];
          const map = {
            'char-list': [{ text: '兰香子', score: 0.99, points: [{ x: 40, y: 18 }, { x: 90, y: 30 }] }],
            'char-detail': [{ text: '兰香子 17/20', score: 0.99, points: [] }],
            'lingzi-detail': [{ text: '来者何人 16/20', score: 0.99, points: [] }],
            'lingzi-up-panel': [{ text: '16 -> 16 普通星脉结晶', score: 0.98, points: [] }],
            'lingzi-up-plus1': [{ text: '16 -> 17 普通星脉结晶1', score: 0.99, points: [] }],
          };
          return { imageWidth: 120, imageHeight: 60, boxes: map[tag] ?? [] };
        },
      },
    });
    const driver = { tapPoint: async () => { idx += 1; }, scrollStep: async () => { idx += 1; } };
    const traverser = new ScrollListTraverser({ vision, driver, now: () => clock, sleep: async () => {} });
    const locator = new EntityLocator({ vision, traverser, driver, now: () => clock, sleep: async () => {} });
    const incrementExecutor = new SafeIncrementExecutor({ vision, driver, now: () => clock, sleep: async () => {} });
    const orchestrator = new GoalOrchestrator({
      locator,
      incrementExecutor,
      profiles: { 'blue-star': profile },
    });

    const res = await orchestrator.executeGoal({
      goalId: 'blue-star-lingzi-dryrun',
      gameId: 'blue-star',
      kind: 'upgrade_equipped_once',
      ownerTarget: { entityType: 'character', name: '兰香子' },
      equippedType: 'lingzi',
      itemTarget: { name: '来者何人' },
      constraints: { exactLevelDelta: 1, dryRun: true },
    });
    expect(res.status).toBe('dry-run');
    expect(res.reason).toBe('would-select-entity');
    expect(res.candidate.label).toBe('兰香子');
    expect(idx).toBe(0);
  });
});
