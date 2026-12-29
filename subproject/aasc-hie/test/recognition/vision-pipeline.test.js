import { describe, expect, it } from 'vitest';
import { PNG } from 'pngjs';
import {
  VisionPipeline,
  computeDHash,
  encodeRgbaToPng,
  resolveRoiRect,
  rgbToHsv,
} from '../../src/recognition/vision-pipeline.js';

const makeSolidImage = (width, height, [r, g, b, a = 255]) => {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = a;
  }
  return { width, height, data };
};

const fillRect = (image, rect, [r, g, b, a = 255]) => {
  for (let y = rect.y; y < rect.y + rect.height; y += 1) {
    for (let x = rect.x; x < rect.x + rect.width; x += 1) {
      const i = (y * image.width + x) * 4;
      image.data[i] = r; image.data[i + 1] = g; image.data[i + 2] = b; image.data[i + 3] = a;
    }
  }
};

describe('VisionPipeline', () => {
  it('拦截黑底红点与纯黑异常帧，同时接受 RGBA 与 PNG 双契约帧', async () => {
    const blackRed = makeSolidImage(100, 100, [4, 4, 4]);
    fillRect(blackRed, { x: 40, y: 40, width: 12, height: 12 }, [220, 15, 15]);
    const normal = makeSolidImage(100, 100, [80, 120, 160]);
    const frames = [
      { image: blackRed, observedAt: 100, source: 'adb-video' },
      { buffer: encodeRgbaToPng(normal), observedAt: 250, source: 'remote-gamepad' },
    ];
    let idx = 0;
    const pipeline = new VisionPipeline({
      frameSource: { next: async () => frames[idx++] },
      now: () => 250,
    });

    const first = await pipeline.captureFresh({ minCapturedAt: 50 });
    expect(first.anomaly).toBe('red-dot-black');
    const second = await pipeline.captureFresh({ minCapturedAt: 200 });
    expect(second.anomaly).toBe('none');
    expect(second.width).toBe(100);
  });

  it('拒绝早于 minCapturedAt 的过期帧并在新鲜帧到达后返回', async () => {
    const img = makeSolidImage(64, 64, [40, 80, 120]);
    const frames = [
      { image: img, observedAt: 100, source: 'test' },
      { image: img, observedAt: 220, source: 'test' },
    ];
    let idx = 0;
    let clock = 200;
    const pipeline = new VisionPipeline({
      frameSource: { next: async () => frames[Math.min(idx++, frames.length - 1)] },
      now: () => clock,
      sleep: async (ms) => { clock += ms; },
    });

    const fresh = await pipeline.captureFresh({ minCapturedAt: 200, timeoutMs: 500 });
    expect(fresh.capturedAt).toBe(220);
  });

  it('精确统计 HSV/RGB 色带占比、检测敌方红色血条矩形并复用局部 OCR 缓存', async () => {
    const img = makeSolidImage(200, 100, [30, 30, 30]);
    fillRect(img, { x: 40, y: 20, width: 80, height: 6 }, [225, 35, 35]);
    fillRect(img, { x: 10, y: 60, width: 60, height: 20 }, [240, 210, 40]);

    let ocrCount = 0;
    const pipeline = new VisionPipeline({
      ocrClient: {
        read: async () => {
          ocrCount += 1;
          return {
            imageWidth: 60,
            imageHeight: 20,
            boxes: [{ text: '别礼 Lv.42', score: 0.96, points: [{ x: 2, y: 2 }, { x: 50, y: 16 }] }],
          };
        },
      },
    });
    const packet = pipeline.normalizeFrame({ image: img, observedAt: 1000, source: 'test' });
    const redRects = pipeline.findColorRectangles(
      packet,
      [0, 0, 1, 0.5],
      { rgb: { rMin: 180, gMax: 80, bMax: 80 } },
      { minWidth: 40, maxWidth: 120, minHeight: 4, maxHeight: 12 },
    );
    expect(redRects).toHaveLength(1);
    expect(redRects[0]).toMatchObject({ x: 40, y: 20, width: 80, height: 6 });

    const gold = pipeline.measureColorRatio(packet, { x: 10, y: 60, width: 60, height: 20 }, {
      hsv: { hMin: 18, hMax: 35, sMin: 150, vMin: 180 },
    });
    expect(gold.ratio).toBeGreaterThan(0.95);
    expect(rgbToHsv(240, 210, 40).h).toBeGreaterThan(20);

    const roi = { id: 'name-box', x: 10, y: 60, width: 60, height: 20 };
    const ocr1 = await pipeline.readRoiOcr(packet, roi, { shortSide: 256 });
    const ocr2 = await pipeline.readRoiOcr(packet, roi, { shortSide: 256 });
    expect(ocr1.text).toBe('别礼 Lv.42');
    expect(ocr1.boxes[0].bounds).toMatchObject({ x: 12, y: 62 });
    expect(ocr2).toEqual(ocr1);
    expect(ocrCount).toBe(1);
    expect(pipeline.stats.ocrCacheHits).toBe(1);
    expect(resolveRoiRect([0.1, 0.2, 0.5, 0.6], { width: 200, height: 100 })).toEqual({ x: 20, y: 20, width: 80, height: 40 });
    expect(computeDHash(img)).toHaveLength(16);
  });

  it('在同屏多个重复图标上执行多目标 NMS 模板匹配', async () => {
    const bg = makeSolidImage(160, 100, [20, 20, 20]);
    const drawIcon = (ox, oy) => {
      fillRect(bg, { x: ox, y: oy, width: 18, height: 18 }, [200, 180, 40]);
      fillRect(bg, { x: ox + 4, y: oy + 4, width: 10, height: 10 }, [40, 40, 180]);
    };
    drawIcon(15, 20);
    drawIcon(75, 20);
    drawIcon(130, 55);

    const tpl = new PNG({ width: 18, height: 18 });
    const tplImg = makeSolidImage(18, 18, [200, 180, 40]);
    fillRect(tplImg, { x: 4, y: 4, width: 10, height: 10 }, [40, 40, 180]);
    tpl.data.set(tplImg.data);
    const tplBuf = PNG.sync.write(tpl);

    const pipeline = new VisionPipeline();
    const packet = pipeline.normalizeFrame({ image: bg, observedAt: 10, source: 'test' });
    const hits = await pipeline.matchRoiMany(packet, [0, 0, 1, 1], { buffer: tplBuf, threshold: 0.92 }, { maxMatches: 10 });
    expect(hits).toHaveLength(3);
    expect(hits.map((h) => h.rect.x).sort((a, b) => a - b)).toEqual([15, 75, 130]);
    pipeline.clearCaches();
  });
});
