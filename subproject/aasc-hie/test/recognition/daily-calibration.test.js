import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { NavigationPackageRepository } from '../../src/package/package-repository.js';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { PNG } from 'pngjs';
import { runCli } from '../../src/cli.js';
import { ProfileRegistry } from '../../src/runtime/profile-registry.js';
import { VisionPipeline, resolveRoiRect } from '../../src/recognition/vision-pipeline.js';
import { ExecutionTraceRecorder, loadReplayTrace } from '../../src/recognition/execution-trace-recorder.js';
import { prepareScreenshot } from '../../src/recognition/screenshot-export.js';
import { comparePosition, replayDaily } from '../../src/recognition/daily-calibration.js';

const registry = await ProfileRegistry.load();
const profile = registry.resolve({ gameId: 'yihuan' });
const gift = profile.rewardModules.explore_guide_daily.glowTargets[0];
const vision = new VisionPipeline();
const secret = 'private-account-123456789';
const frame = (seq, shade = [30, 175, 248], offset = 0) => {
  const image = new PNG({ width: 200, height: 100 });
  image.data.fill(Buffer.from([36, 65, 55, 255]));
  const rect = resolveRoiRect(gift.roi, image);
  for (let y = rect.y; y < rect.y + rect.height; y += 1) {
    for (let x = rect.x; x < rect.x + rect.width; x += 1) image.data.set([...shade, 255], 4 * (y * image.width + x));
  }
  for (let i = 0; i < 10; i += 1) {
    for (let j = 0; j < 10; j += 1) {
      const level = Math.floor((i * 17 + j * j * 30) % 255);
      image.data.set([level, level, level, 255], 4 * ((75 + i) * image.width + 135 + offset + j));
    }
  }
  return vision.normalizeFrame({ image, frameSeq: seq, observedAt: seq });
};

describe('脱敏与独立离线校准', () => {
  let root;
  let recorder;
  const begin = (dryRun = false) => recorder.beginSession({
    gameId: profile.gameId, profileId: profile.id, account: secret, kind: 'claim_rewards', dryRun,
    goalId: secret, context: { password: secret },
  }, { redactionPolicy: profile.screenshotExport });
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'daily-calibration-'));
    recorder = new ExecutionTraceRecorder({ outputRoot: root, debugOverlay: true });
  });
  afterEach(async () => { await rm(root, { recursive: true, force: true }); });

  it('独立启动普通导航与配置检查均不加载 OpenCV', async () => {
    const cli = new URL('../../src/cli.js', import.meta.url).href;
    const program = [
      'import { createRequire } from "node:module";',
      'const require = createRequire(import.meta.url);',
      'const { runCli } = await import(' + JSON.stringify(cli) + ');',
      'await runCli(["nav-check"]);',
      'await runCli(["daily-check"]);',
      'console.log(Object.keys(require.cache).some((key) => key.includes("opencv-js")));',
    ].join('\n');
    const result = await promisify(execFile)(process.execPath, ['--input-type=module', '--eval', program]);
    expect(result.stdout.trim()).toBe('false');
  }, 20000);

  it('白名单同时覆盖异常对象、图像缓冲、OCR、SVG、目录名与未知界面', async () => {
    const session = await begin();
    const packet = frame(1);
    const details = { scene: 'game', rawText: secret, calibrated: { packet }, candidate: { label: secret, score: .92 } };
    await session.recordFrame(secret, packet, details, [{ bounds: { x: 5, y: 6, width: 9, height: 5 }, label: secret }]);
    await session.recordFrame('session-unknown', packet, { raw: secret, scene: 'unknown' });
    session.recordEvent('goal-error', { message: secret, reason: secret, packet });
    await session.finalize({ reason: secret, status: 'handoff-ai', text: secret });
    const files = await readdir(session.dir);
    expect(session.dir).not.toContain(secret);
    expect(files.filter((name) => name.endsWith('.png'))).toHaveLength(1);
    for (const file of files) {
      expect(file).not.toContain(secret);
      expect(await readFile(join(session.dir, file), 'utf8')).not.toContain(secret);
    }
    const { trace, frames } = await loadReplayTrace(session.dir);
    expect(trace.records[0].details.candidate).toEqual({ score: .92 });
    expect(trace.records[1].screenshot.status).toBe('withheld');
    expect(frames).toHaveLength(1);
    expect(JSON.stringify(trace).length).toBeLessThan(2400);
    const out = prepareScreenshot(PNG.sync.write(packet.image), profile.screenshotExport, 'cloud-home');
    expect([...PNG.sync.read(out.buffer).data.slice(0, 4)]).toEqual([0, 0, 0, 255]);
  });

  it('本地模板合成样本经 nav-observe 脱敏和回放仍命中，未知画面不输出 PNG 或 SVG', async () => {
    const navPath = fileURLToPath(new URL('../../data/packages/cloud-yihuan-daily.nav.md', import.meta.url));
    const script = fileURLToPath(new URL('../../scripts/nav-observe.js', import.meta.url));
    const nav = await new NavigationPackageRepository().load(navPath);
    const asset = nav.assets.find((a) => a.id === 'city-marker');
    const marker = PNG.sync.read(Buffer.from(asset.dataBase64, 'base64'));
    const canvas = new PNG({ width: 800, height: 400 });
    canvas.data.fill(Buffer.from([56, 31, 68, 255]));
    const observe = async () => {
      const input = join(root, 'synthetic.png');
      await writeFile(input, PNG.sync.write(canvas));
      const { stdout } = await promisify(execFile)(process.execPath,
        [script, navPath, input, '--evidence-dir', root, '--debug-overlay']);
      return JSON.parse(stdout);
    };
    const negative = await observe();
    expect(negative.replayEvidence.status).toBe('withheld');
    expect(await readdir(negative.replayEvidence.directory)).toEqual(['observation.json']);
    PNG.bitblt(marker, canvas, 0, 0, marker.width, marker.height, 96, 64);
    const positive = await observe();
    expect(positive.topmost).toBe('city');
    expect(positive.replayEvidence.status).toBe('redacted');
    await writeFile(join(positive.replayEvidence.directory, 'labels.json'),
      JSON.stringify({ samples: [{ kind: 'navigation', index: 1, expected: 'city' }] }));
    const report = await replayDaily(root);
    expect(report.games.yihuan).toMatchObject({
      dryRuns: 2, executions: 0, completionRate: null, withheld: 1, reviewed: 1, replayed: 1, mismatches: 0,
    });
  }, 90000);

  it('拒绝不可信记录、导出帧篡改和路径穿越，其他会话继续统计', async () => {
    const session = await begin();
    await session.recordFrame('reward-scan', frame(1), { scene: 'game' });
    const trace = await session.finalize({ status: 'completed' });
    const item = trace.records[0].screenshot;
    await writeFile(join(session.dir, item.file), 'bad');
    await expect(loadReplayTrace(session.dir)).rejects.toThrow('evidence-digest-mismatch');
    item.file = '../outside.png';
    await writeFile(join(session.dir, 'trace.json'), JSON.stringify(trace));
    await expect(loadReplayTrace(session.dir)).rejects.toThrow('unsafe-evidence-path');
    await (await begin()).finalize({ status: 'handoff-human' });
    const summary = await replayDaily(root);
    expect(summary.status).toBe('invalid');
    expect(summary.errors).toHaveLength(1);
    expect(summary.games.yihuan.humanHandoffs).toBe(1);
  });

  it('重复回放蓝白和粉勾两态、模板漂移与正反标签，输出建议但不改原配置', async () => {
    const session = await begin();
    const details = { scene: 'game', activity: 70, moduleId: 'explore_guide_daily', gifts: [{ id: gift.id }] };
    await session.recordFrame('reward-scan', frame(1), details);
    await session.recordFrame('reward-scan', frame(2, [235, 70, 155], 12), details);
    await session.finalize({ status: 'completed' });
    const other = await begin(true);
    await other.finalize({ status: 'dry-run' });
    const samples = [
      { index: 1, kind: 'gift', id: gift.id, expected: 'claimable' },
      { index: 2, kind: 'gift', id: gift.id, expected: 'claimed' },
      { index: 2, kind: 'gift', id: gift.id, expected: 'claimable' },
      { index: 1, kind: 'gift', id: gift.id, activity: 0, expected: 'not-reached' },
      { index: 2, kind: 'template', reference: 1, templateRoi: [.675, .75, .725, .85],
        expected: 'present', path: 'increments.restock.confirmPoint' },
    ];
    await writeFile(join(session.dir, 'labels.json'), JSON.stringify({ samples }));
    const original = JSON.stringify(profile);
    const report = await replayDaily(root, { registry });
    expect(report.errors).toEqual([]);
    expect(report.games.yihuan).toMatchObject({
      sessions: 2, executions: 1, verified: 1, dryRuns: 1, completionRate: 1, reviewed: 5, replayed: 5, mismatches: 1,
    });
    expect(report.suggestions).toHaveLength(1);
    expect(report.suggestions[0]).toMatchObject({ dx: .06, requiresReview: true, proposed: { x: .76, y: .8 } });
    expect(JSON.stringify(profile)).toBe(original);
    expect(await runCli(['daily-replay', '--file', root])).toEqual(report);
    expect(await runCli(['daily-check'])).toMatchObject({ count: 9 });
    await expect(runCli(['daily-replay', '--file', root, '--enable-execution'])).rejects.toThrow('daily-offline-only');
    await expect(runCli(['daily-check', '--serial', 'invalid'])).rejects.toThrow('daily-offline-only');
  });

  it('漂移过大保留复核标记，无样本不宣称验证通过', async () => {
    const dx = comparePosition(profile, 'increments.restock.confirmPoint', { x: .02, y: .8, normalized: true });
    expect(dx.drift).toBe(true);
    expect(dx.proposed).toBeUndefined();
    expect(await replayDaily(root)).toMatchObject({ status: 'no-samples', sessions: [] });
    expect(() => comparePosition(profile, '__proto__.xy', { x: .2, y: .4 })).toThrow();
  });

  it('未命中模板时忽略手填坐标，缺图只核记录，自动比较实测提交位置', async () => {
    const session = await begin();
    await session.recordFrame('increment-before-commit', frame(1), {
      scene: 'game', operation: 'restock', point: { x: 152, y: 80 },
    });
    await session.recordFrame('session-unknown', frame(2), { scene: 'unknown', reason: 'unverified' });
    await session.recordFrame('reward-scan', frame(3), { scene: 'game' });
    await session.finalize({ status: 'uncertain' });
    const samples = [
      { kind: 'outcome', index: 2, expected: 'unverified' },
      { kind: 'template', index: 3, reference: 1, templateRoi: [.675, .75, .725, .85], searchRoi: [0, 0, .2, .2],
        point: { x: .6, y: .8, normalized: true }, path: 'increments.restock.confirmPoint' },
    ];
    await writeFile(join(session.dir, 'labels.json'), JSON.stringify({ samples }));
    const report = await replayDaily(root);
    expect(report.games.yihuan).toMatchObject({ reviewed: 1, replayed: 0, withheld: 1, handoffs: 1 });
    expect(report.suggestions).toMatchObject([{ dx: .06, index: 1 }]);
    expect(report.sessions[0].comparisons[1].state).toBe('absent');
    samples[1].reference = 3;
    await writeFile(join(session.dir, 'labels.json'), JSON.stringify({ samples }));
    expect((await replayDaily(root)).errors[0].reason).toBe('self-reference-template');
  });
});
