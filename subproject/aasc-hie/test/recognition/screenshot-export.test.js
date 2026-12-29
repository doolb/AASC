import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import jpeg from 'jpeg-js';
import { PNG } from 'pngjs';
import { afterEach, describe, expect, it } from 'vitest';
import { createGameNavAgent } from '../../../aasc-agent/src/game-nav-host.js';
import { NavigationPackageRepository } from '../../src/package/package-repository.js';
import { prepareScreenshot, writeReplayEvidence } from '../../src/recognition/screenshot-export.js';

const capture = new PNG({ width: 8, height: 6 });
const originalPixel = [20, 80, 170, 255];
capture.data.fill(Buffer.from(originalPixel));
const input = PNG.sync.write(capture);
const bounds = { x: 2, y: 4, width: 4, height: 2 };
const profile = { width: 8, height: 6, regions: [bounds] };
const policy = { profiles: [profile] };
const sourceSha256 = createHash('sha256').update(input).digest('hex');

const pixel = (image, x, y) => {
  const offset = (y * image.width + x) * 4;
  return [...image.data.subarray(offset, offset + 4)];
};

describe('导航回放截图导出', () => {
  let root;
  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
    root = undefined;
  });

  it('只覆盖校准矩形，不修改原 PNG 或其他像素', () => {
    const screenshot = prepareScreenshot(input, policy);
    const exported = PNG.sync.read(screenshot.buffer);
    expect(screenshot.status).toBe('redacted');
    for (let y = 0; y < exported.height; y += 1) {
      for (let x = 0; x < exported.width; x += 1) {
        const inside = x >= 2 && x < 6 && y >= 4;
        expect(pixel(exported, x, y)).toEqual(inside ? [0, 0, 0, 255] : originalPixel);
      }
    }
    expect(pixel(PNG.sync.read(input), 2, 4)).toEqual(originalPixel);
  });

  it('按画面实际编码读取 JPEG，并将脱敏产物保存为 PNG', () => {
    const screenshot = prepareScreenshot(jpeg.encode(capture, 85).data, policy);
    expect(screenshot).toMatchObject({ status: 'redacted', frameSize: { width: 8, height: 6 } });
    expect(pixel(PNG.sync.read(screenshot.buffer), 5, 5)).toEqual([0, 0, 0, 255]);
  });

  it.each([
    [null, 'redaction-profile-missing'],
    [{ profiles: [{ ...profile, width: 12 }] }, 'redaction-profile-missing'],
    [{ profiles: [profile, profile] }, 'redaction-profile-ambiguous'],
    [{ profiles: [{ ...profile, regions: [{ ...bounds, width: 9 }] }] }, 'invalid-redaction-region'],
    [{ profiles: [{ ...profile, regions: [] }] }, 'invalid-redaction-region'],
  ])('抑制缺少有效标定的截图', (settings, reason) => {
    const screenshot = prepareScreenshot(input, settings);
    expect(screenshot).toEqual({ status: 'withheld', reason, frameSize: { width: 8, height: 6 } });
  });

  it('分别处理无脱敏配置和损坏的输入', () => {
    expect(prepareScreenshot(input)).toMatchObject({ status: 'exported', frameSize: { width: 8, height: 6 } });
    expect(prepareScreenshot(Buffer.from('broken'), policy)).toEqual({ status: 'withheld', reason: 'frame-decode-failed' });
  });

  it('将调试标记画在已脱敏的副本上，原图与导出图的摘要分开记录', async () => {
    root = await mkdtemp(join(tmpdir(), 'aasc-replay-test-'));
    const screenshot = prepareScreenshot(input, policy);
    const options = {
      screenshot,
      sourceSha256,
      navigationPackage: { metadata: { id: 'endfield', version: 'test-version' }, revision: 2 },
      observation: { observedAt: 123, resourceName: '萤壳虫' },
      overlayRegions: [{ bounds, label: 'OCR <萤壳虫>', confidence: 0.99 }],
    };
    const result = await writeReplayEvidence(root, options);
    const files = await readdir(result.directory);
    expect(files.sort()).toEqual(['debug.svg', 'frame.png', 'observation.json']);
    const record = JSON.parse(await readFile(join(result.directory, 'observation.json'), 'utf8'));
    const saved = await readFile(join(result.directory, 'frame.png'));
    expect(record).toMatchObject({
      frame: { sourceSha256, file: 'frame.png', overlay: 'debug.svg' },
      navigationPackage: { id: 'endfield', revision: 2, version: 'test-version' },
      observation: { observedAt: 123, resourceName: '萤壳虫' },
    });
    expect(record.frame.exportedSha256).toBe(createHash('sha256').update(saved).digest('hex'));
    expect(record.frame.exportedSha256).not.toBe(sourceSha256);
    const overlay = await readFile(join(result.directory, 'debug.svg'), 'utf8');
    expect(overlay).toContain(saved.toString('base64'));
    expect(overlay).toContain('OCR &lt;萤壳虫&gt; 0.990');
    expect(overlay).not.toContain(input.toString('base64'));

    const withheld = await writeReplayEvidence(root, { ...options, screenshot: prepareScreenshot(input, null) });
    expect(withheld.directory).not.toBe(result.directory);
    expect(await readdir(withheld.directory)).toEqual(['observation.json']);
    expect(JSON.parse(await readFile(join(withheld.directory, 'observation.json'), 'utf8')).screenshot)
      .toEqual({ status: 'withheld', reason: 'redaction-profile-missing' });
  });

  it('Agent 工具只提供脱敏附件，标定不符时省略附件', async () => {
    const packagePath = new URL('../../data/packages/cloud-endfield-daily.nav.md', import.meta.url);
    const endfieldCollectionPackage = await new NavigationPackageRepository().load(packagePath);
    const frame = new PNG({ width: 1280, height: 800 });
    frame.data.fill(Buffer.from(originalPixel));
    const original = PNG.sync.write(frame);
    const outOfProfile = input;
    let current = original;
    const agent = createGameNavAgent(null, {
      endfieldCollectionPackage,
      enableOcr: false,
      frameSource: { next: async () => ({ buffer: current }) },
    });

    const safe = await agent.tool.execute({ action: 'run' });
    expect(safe.screenshotExport.status).toBe('redacted');
    expect(safe.source_sha256).toBe(createHash('sha256').update(original).digest('hex'));
    const screenshot = PNG.sync.read(Buffer.from(safe.screenshotBase64, 'base64'));
    expect(pixel(screenshot, 62, 775)).toEqual([0, 0, 0, 255]);
    expect(pixel(screenshot, 0, 768)).toEqual([0, 0, 0, 255]);
    expect(pixel(screenshot, 220, 799)).toEqual([0, 0, 0, 255]);
    expect(pixel(screenshot, 62, 767)).toEqual(originalPixel);
    expect(pixel(screenshot, 1150, 780)).toEqual([0, 0, 0, 255]);

    current = outOfProfile;
    const withheld = await agent.tool.execute({ action: 'run' });
    expect(withheld.screenshotExport).toMatchObject({ status: 'withheld', reason: 'redaction-profile-missing' });
    expect(withheld).not.toHaveProperty('screenshotBase64');
  });
});
