import { PNG } from 'pngjs';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { NavigationPackageRepository } from '../../src/package/package-repository.js';
import { EndfieldCollectionRecognizer } from '../../src/recognition/endfield-collection-recognizer.js';

const makeFrame = (width = 1280, height = 800) => PNG.sync.write(new PNG({ width, height }));
const hit = { matched: true, score: 0.99, rect: { x: 25, y: 30, width: 118, height: 32 } };
const miss = { matched: false, score: 0.4, rect: null };

describe('终末地采集提示确认', () => {
  let navigationPackage;
  let frame;
  beforeAll(async () => {
    const packagePath = new URL('../../data/packages/cloud-endfield-daily.nav.md', import.meta.url);
    navigationPackage = await new NavigationPackageRepository().load(packagePath);
    frame = makeFrame();
  });

  it('在同一张局部图匹配提示和 OCR，并保留原图坐标', async () => {
    const matchAll = vi.fn().mockResolvedValue([hit, miss]);
    const read = vi.fn().mockResolvedValue({ boxes: [{ text: '萤 壳 虫', score: 0.99 }] });
    const recognizer = new EndfieldCollectionRecognizer({ navigationPackage, ocrClient: { read }, matcher: { matchAll } });

    const result = await recognizer.observe(frame);

    expect(result).toMatchObject({
      status: 'confirmed',
      resourceName: '萤壳虫',
      stateId: 'pickup-glowbug',
      evidence: { template: { bounds: { x: 815, y: 548 } } },
    });
    const [region, options] = read.mock.calls[0];
    expect(region).toBe(matchAll.mock.calls[0][0]);
    expect(PNG.sync.read(region)).toMatchObject({ width: 345, height: 88 });
    expect(options).toEqual({ shortSide: 256 });
  });

  it.each([
    [[miss, miss], 'absent', 'collection-prompt-not-found'],
    [[hit, hit], 'unconfirmed', 'ambiguous-template'],
  ])('模板证据不足时跳过 OCR', async (matches, status, reason) => {
    const read = vi.fn();
    const matcher = { matchAll: vi.fn().mockResolvedValue(matches) };
    const recognizer = new EndfieldCollectionRecognizer({ navigationPackage, ocrClient: { read }, matcher });

    expect(await recognizer.observe(frame)).toMatchObject({ status, reason });
    expect(read).not.toHaveBeenCalled();
  });

  it('OCR 异常、读错资源或返回低置信文本都保留未确认', async () => {
    const matcher = { matchAll: vi.fn().mockResolvedValue([hit, miss]) };
    const read = vi.fn()
      .mockRejectedValueOnce(new Error('service unavailable'))
      .mockResolvedValueOnce({ boxes: [{ text: '中黯石', score: 0.98 }] })
      .mockResolvedValueOnce({ boxes: [{ text: '萤壳虫', score: 0.7 }] });
    const recognizer = new EndfieldCollectionRecognizer({ navigationPackage, ocrClient: { read }, matcher });

    expect(await recognizer.observe(frame)).toMatchObject({ status: 'unconfirmed', reason: 'ocr-failed' });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const result = await recognizer.observe(frame);
      expect(result).toMatchObject({ status: 'unconfirmed', reason: 'resource-name-unconfirmed' });
      expect(result).not.toHaveProperty('resourceName');
      expect(result).not.toHaveProperty('stateId');
    }
  });

  it('按解码尺寸处理不支持的画面和损坏帧', async () => {
    const matchAll = vi.fn();
    const recognizer = new EndfieldCollectionRecognizer({ navigationPackage, matcher: { matchAll } });

    expect(await recognizer.observe(makeFrame(800, 600))).toMatchObject({ reason: 'unsupported-frame-size' });
    expect(await recognizer.observe(Buffer.from('broken'))).toMatchObject({ reason: 'frame-decode-failed' });
    expect(matchAll).not.toHaveBeenCalled();
  });
});
