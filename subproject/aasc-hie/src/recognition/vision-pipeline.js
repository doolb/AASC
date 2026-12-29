import { PNG } from 'pngjs';
import { decodeCapturedImage } from './image-decoder.js';
import { OpenCvImageMatcher } from './image-matcher.js';

const DEFAULT_OCR_CACHE_LIMIT = 128;

/** 将单个 RGB 像素转换到 OpenCV 兼容的 HSV 空间（H: 0..180, S: 0..255, V: 0..255）。 */
export const rgbToHsv = (r, g, b) => {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  let h = 0;
  if (delta > 0) {
    if (max === r) h = 60 * (((g - b) / delta) % 6);
    else if (max === g) h = 60 * ((b - r) / delta + 2);
    else h = 60 * ((r - g) / delta + 4);
    if (h < 0) h += 360;
  }
  const s = max === 0 ? 0 : (delta / max) * 255;
  return { h: h / 2, s, v: max };
};

/** 判定像素是否满足指定的 RGB 或 HSV 范围约束。 */
export const matchesColorSpec = (r, g, b, spec = {}) => {
  if (spec.rgb) {
    const { rMin = 0, rMax = 255, gMin = 0, gMax = 255, bMin = 0, bMax = 255 } = spec.rgb;
    if (r < rMin || r > rMax || g < gMin || g > gMax || b < bMin || b > bMax) return false;
  }
  if (spec.hsv) {
    const { h, s, v } = rgbToHsv(r, g, b);
    const { hMin = 0, hMax = 180, sMin = 0, sMax = 255, vMin = 0, vMax = 255 } = spec.hsv;
    const hueMatch = hMin <= hMax ? (h >= hMin && h <= hMax) : (h >= hMin || h <= hMax);
    if (!hueMatch || s < sMin || s > sMax || v < vMin || v > vMax) return false;
  }
  return true;
};

/**
 * 将归一化 ROI（[0..1]）或像素 ROI 规范化为合法整数像素边界。
 * 支持 { x, y, width, height, normalized } 或 [x1, y1, x2, y2] 归一化四元组。
 */
export const resolveRoiRect = (roi, frameSize) => {
  if (!roi) return { x: 0, y: 0, width: frameSize.width, height: frameSize.height };
  if (Array.isArray(roi) && roi.length === 4 && roi.every(Number.isFinite)) {
    const [x1, y1, x2, y2] = roi;
    const x = Math.max(0, Math.min(frameSize.width - 1, Math.floor(x1 * frameSize.width)));
    const y = Math.max(0, Math.min(frameSize.height - 1, Math.floor(y1 * frameSize.height)));
    const right = Math.max(x + 1, Math.min(frameSize.width, Math.ceil(x2 * frameSize.width)));
    const bottom = Math.max(y + 1, Math.min(frameSize.height, Math.ceil(y2 * frameSize.height)));
    return { x, y, width: right - x, height: bottom - y };
  }
  const normalized = roi.normalized === true
    || (roi.x >= 0 && roi.y >= 0 && roi.width > 0 && roi.height > 0
      && roi.x <= 1 && roi.y <= 1 && roi.width <= 1 && roi.height <= 1);
  const rawX = normalized ? Math.floor(roi.x * frameSize.width) : Math.floor(roi.x);
  const rawY = normalized ? Math.floor(roi.y * frameSize.height) : Math.floor(roi.y);
  const rawW = normalized ? Math.ceil(roi.width * frameSize.width) : Math.ceil(roi.width);
  const rawH = normalized ? Math.ceil(roi.height * frameSize.height) : Math.ceil(roi.height);
  const x = Math.max(0, Math.min(frameSize.width - 1, rawX));
  const y = Math.max(0, Math.min(frameSize.height - 1, rawY));
  const width = Math.max(1, Math.min(frameSize.width - x, rawW));
  const height = Math.max(1, Math.min(frameSize.height - y, rawH));
  return { x, y, width, height };
};

/** 从 RGBA 图像中裁剪指定矩形区域，返回独立 RGBA 子图与偏移。 */
export const cropRgbaRegion = (image, rect) => {
  const data = new Uint8Array(rect.width * rect.height * 4);
  for (let row = 0; row < rect.height; row += 1) {
    const srcStart = ((rect.y + row) * image.width + rect.x) * 4;
    const dstStart = row * rect.width * 4;
    data.set(image.data.subarray(srcStart, srcStart + rect.width * 4), dstStart);
  }
  return { width: rect.width, height: rect.height, data, offsetX: rect.x, offsetY: rect.y };
};

/** 计算 RGBA 图像的 64 位 dHash（9×8 灰度相邻差分哈希），用于轻量变化检测与缓存键。 */
export const computeDHash = (image) => {
  const cols = 9;
  const rows = 8;
  const luma = new Float32Array(cols * rows);
  for (let r = 0; r < rows; r += 1) {
    const sy = Math.min(image.height - 1, Math.floor((r + 0.5) * image.height / rows));
    for (let c = 0; c < cols; c += 1) {
      const sx = Math.min(image.width - 1, Math.floor((c + 0.5) * image.width / cols));
      const idx = (sy * image.width + sx) * 4;
      luma[r * cols + c] = 0.299 * image.data[idx] + 0.587 * image.data[idx + 1] + 0.114 * image.data[idx + 2];
    }
  }
  let hex = '';
  for (let r = 0; r < rows; r += 1) {
    let byte = 0;
    for (let c = 0; c < 8; c += 1) {
      byte = (byte << 1) | (luma[r * cols + c] > luma[r * cols + c + 1] ? 1 : 0);
    }
    hex += byte.toString(16).padStart(2, '0');
  }
  return hex;
};

/** 计算两张同尺寸 RGBA 图像的平均绝对亮度差（归一化到 [0, 1]）。 */
export const computeMeanAbsDiff = (left, right, step = 2) => {
  if (!left || !right || left.width !== right.width || left.height !== right.height) return 1;
  const stride = Math.max(1, step);
  let total = 0;
  let samples = 0;
  for (let y = 0; y < left.height; y += stride) {
    for (let x = 0; x < left.width; x += stride) {
      const i = (y * left.width + x) * 4;
      total += (Math.abs(left.data[i] - right.data[i])
        + Math.abs(left.data[i + 1] - right.data[i + 1])
        + Math.abs(left.data[i + 2] - right.data[i + 2])) / (3 * 255);
      samples += 1;
    }
  }
  return samples ? total / samples : 0;
};

/** 将 RGBA 子图编码为 PNG Buffer（按需用于局部 OCR）。 */
export const encodeRgbaToPng = (image) => {
  const png = new PNG({ width: image.width, height: image.height });
  png.data.set(image.data);
  return PNG.sync.write(png);
};

/** 默认异常帧检测表（检测黑底红点云流异常与纯黑画面）。 */
const DEFAULT_ANOMALY_DETECTORS = [
  {
    name: 'red-dot-black',
    check: (stats) => stats.nearBlackRatio > 0.96 && stats.redPixelRatio > 0.001,
  },
  {
    name: 'black-screen',
    check: (stats) => stats.nearBlackRatio > 0.995,
  },
];

/** 采样整帧基础颜色统计，供异常帧拦截使用。 */
export const sampleFrameColorStats = (image, step = 12) => {
  const stride = Math.max(1, step);
  let total = 0;
  let nearBlack = 0;
  let redPixels = 0;
  for (let y = 0; y < image.height; y += stride) {
    for (let x = 0; x < image.width; x += stride) {
      const idx = (y * image.width + x) * 4;
      const r = image.data[idx];
      const g = image.data[idx + 1];
      const b = image.data[idx + 2];
      total += 1;
      if (r < 18 && g < 18 && b < 18) nearBlack += 1;
      else if (r > 160 && g < 60 && b < 60) redPixels += 1;
    }
  }
  return {
    total,
    nearBlackRatio: total ? nearBlack / total : 0,
    redPixelRatio: total ? redPixels / total : 0,
  };
};

/**
 * 统一视觉管线：负责新鲜帧采集、RGBA/Buffer 双契约归一化、异常帧拦截、
 * ROI 裁剪、HSV/RGB 像素探测、帧差分门控及带 LRU 缓存的局部 OCR 与模板匹配。
 */
export class VisionPipeline {
  constructor(options = {}) {
    this.frameSource = options.frameSource;
    this.matcher = options.matcher ?? new OpenCvImageMatcher();
    this.ocrClient = options.ocrClient;
    this.now = options.now ?? (() => Date.now());
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.anomalyDetectors = options.anomalyDetectors ?? DEFAULT_ANOMALY_DETECTORS;
    this.ocrCacheLimit = Math.max(8, Number(options.ocrCacheLimit ?? DEFAULT_OCR_CACHE_LIMIT));
    this.roiOcrCache = new Map();
    this.frameSequence = 0;
    this.lastFrame = null;
    this.stats = { framesCaptured: 0, ocrCalls: 0, ocrCacheHits: 0 };
  }

  /** 将任意原始帧（含 RGBA image 或 JPEG/PNG buffer）归一化为 FramePacket。 */
  normalizeFrame(raw) {
    if (!raw || typeof raw !== 'object') throw new Error('frame is required');
    const hasImage = Boolean(raw.image?.data && Number.isInteger(raw.image.width) && Number.isInteger(raw.image.height));
    const hasBuffer = Boolean(raw.buffer && raw.buffer.length > 0);
    if (!hasImage && !hasBuffer) throw new Error('frame must contain image or non-empty buffer');
    const image = hasImage ? raw.image : decodeCapturedImage(raw.buffer);
    const capturedAt = Number.isFinite(raw.capturedAt)
      ? raw.capturedAt
      : (Number.isFinite(raw.observedAt) ? raw.observedAt : this.now());
    const frameSeq = Number.isInteger(raw.frameSeq) ? raw.frameSeq : ++this.frameSequence;
    const colorStats = sampleFrameColorStats(image);
    const hitAnomaly = this.anomalyDetectors.find((detector) => detector.check(colorStats));
    return {
      frameSeq,
      capturedAt,
      observedAt: capturedAt,
      source: raw.source ?? 'external',
      width: image.width,
      height: image.height,
      image,
      rawBuffer: hasBuffer ? raw.buffer : null,
      dHash: computeDHash(image),
      colorStats,
      anomaly: hitAnomaly ? hitAnomaly.name : 'none',
    };
  }

  /** 采集一帧不早于 minCapturedAt 的新鲜帧，拒绝在途过期缓冲。 */
  async captureFresh({ minCapturedAt = 0, timeoutMs = 5000, pollIntervalMs = 20 } = {}) {
    if (!this.frameSource?.next) throw new Error('frameSource.next is required');
    const deadline = this.now() + timeoutMs;
    let attempts = 0;
    while (this.now() <= deadline || attempts === 0) {
      attempts += 1;
      const raw = await this.frameSource.next();
      const packet = this.normalizeFrame(raw);
      if (packet.capturedAt >= minCapturedAt) {
        this.stats.framesCaptured += 1;
        this.lastFrame = packet;
        return packet;
      }
      if (this.now() >= deadline) break;
      await this.sleep(pollIntervalMs);
    }
    throw new Error('stale-frame-timeout');
  }

  /** 判断两帧之间指定 ROI 是否发生实质画面变化。 */
  hasRegionChanged(prevPacket, currPacket, roi, threshold = 0.015) {
    if (!prevPacket || !currPacket) return true;
    const rect = resolveRoiRect(roi, currPacket);
    const prevRect = resolveRoiRect(roi, prevPacket);
    if (rect.width !== prevRect.width || rect.height !== prevRect.height) return true;
    const diff = computeMeanAbsDiff(cropRgbaRegion(prevPacket.image, prevRect), cropRgbaRegion(currPacket.image, rect));
    return diff >= threshold;
  }

  /** 统计指定 ROI 内命中目标 RGB/HSV 颜色的像素比例及横向覆盖比例。 */
  measureColorRatio(packet, roi, colorSpec, { step = 1 } = {}) {
    const rect = resolveRoiRect(roi, packet);
    const stride = Math.max(1, step);
    let matched = 0;
    let total = 0;
    const colHits = new Uint8Array(rect.width);
    for (let dy = 0; dy < rect.height; dy += stride) {
      const y = rect.y + dy;
      for (let dx = 0; dx < rect.width; dx += stride) {
        const x = rect.x + dx;
        const idx = (y * packet.width + x) * 4;
        total += 1;
        if (matchesColorSpec(packet.image.data[idx], packet.image.data[idx + 1], packet.image.data[idx + 2], colorSpec)) {
          matched += 1;
          colHits[dx] = 1;
        }
      }
    }
    let coveredCols = 0;
    let sampledCols = 0;
    for (let dx = 0; dx < rect.width; dx += stride) {
      sampledCols += 1;
      if (colHits[dx]) coveredCols += 1;
    }
    return {
      rect,
      ratio: total ? matched / total : 0,
      horizontalFill: sampledCols ? coveredCols / sampledCols : 0,
      matchedPixels: matched,
      totalPixels: total,
    };
  }

  /** 在指定 ROI 中搜索满足尺寸要求的水平色带矩形（如敌方血条检测）。 */
  findColorRectangles(packet, roi, colorSpec, {
    minWidth = 20, maxWidth = 400, minHeight = 2, maxHeight = 20, minRowFill = 0.55,
  } = {}) {
    const rect = resolveRoiRect(roi, packet);
    const runs = [];
    for (let dy = 0; dy < rect.height; dy += 1) {
      const y = rect.y + dy;
      let runStart = -1;
      let gap = 0;
      for (let dx = 0; dx <= rect.width; dx += 1) {
        let hit = false;
        if (dx < rect.width) {
          const idx = (y * packet.width + (rect.x + dx)) * 4;
          hit = matchesColorSpec(packet.image.data[idx], packet.image.data[idx + 1], packet.image.data[idx + 2], colorSpec);
        }
        if (hit) {
          if (runStart < 0) runStart = dx;
          gap = 0;
        } else if (runStart >= 0) {
          gap += 1;
          if (gap > 2 || dx === rect.width) {
            const runEnd = dx - gap;
            const width = runEnd - runStart + 1;
            if (width >= minWidth && width <= maxWidth) {
              runs.push({ x: rect.x + runStart, y, width, height: 1 });
            }
            runStart = -1;
            gap = 0;
          }
        }
      }
    }
    // 将相邻行水平重叠的色段合并为矩形候选
    const merged = [];
    for (const run of runs) {
      const parent = merged.find((box) => run.y <= box.y + box.height + 1
        && Math.min(box.x + box.width, run.x + run.width) - Math.max(box.x, run.x) >= Math.min(box.width, run.width) * minRowFill);
      if (parent) {
        const right = Math.max(parent.x + parent.width, run.x + run.width);
        parent.x = Math.min(parent.x, run.x);
        parent.width = right - parent.x;
        parent.height = run.y - parent.y + 1;
      } else {
        merged.push({ ...run });
      }
    }
    return merged.filter((box) => box.width >= minWidth && box.width <= maxWidth
      && box.height >= minHeight && box.height <= maxHeight);
  }

  /** 按需裁剪 ROI 执行 OCR，使用 ROI dHash 缓存避免重复识别静态局部画面。 */
  async readRoiOcr(packet, roi, options = {}) {
    if (!this.ocrClient?.read) throw new Error('ocrClient.read is required');
    const rect = resolveRoiRect(roi, packet);
    const crop = cropRgbaRegion(packet.image, rect);
    const roiHash = computeDHash(crop);
    const roiId = roi?.id ?? `${rect.x},${rect.y},${rect.width},${rect.height}`;
    const cacheKey = `${roiId}:${roiHash}`;
    if (!options.bypassCache && this.roiOcrCache.has(cacheKey)) {
      this.stats.ocrCacheHits += 1;
      const cached = this.roiOcrCache.get(cacheKey);
      this.roiOcrCache.delete(cacheKey);
      this.roiOcrCache.set(cacheKey, cached);
      return cached;
    }
    this.stats.ocrCalls += 1;
    const pngBuffer = encodeRgbaToPng(crop);
    const raw = await this.ocrClient.read(pngBuffer, {
      ...(options.shortSide === undefined ? {} : { shortSide: options.shortSide }),
      ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    });
    const scaleX = rect.width / (raw.imageWidth || rect.width);
    const scaleY = rect.height / (raw.imageHeight || rect.height);
    const minScore = Number(options.minScore ?? 0);
    const boxes = (raw.boxes ?? [])
      .filter((box) => !Number.isFinite(box.score) || box.score >= minScore)
      .map((box) => {
        const points = (box.points ?? []).map((pt) => ({
          x: Math.round(pt.x * scaleX + rect.x),
          y: Math.round(pt.y * scaleY + rect.y),
        }));
        const xs = points.map((pt) => pt.x);
        const ys = points.map((pt) => pt.y);
        const bounds = xs.length ? {
          x: Math.min(...xs),
          y: Math.min(...ys),
          width: Math.max(1, Math.max(...xs) - Math.min(...xs)),
          height: Math.max(1, Math.max(...ys) - Math.min(...ys)),
        } : rect;
        return { text: box.text, score: box.score, points, bounds };
      });
    const result = {
      roi: rect,
      roiHash,
      boxes,
      text: boxes.map((box) => box.text).join(' ').trim(),
    };
    this.roiOcrCache.set(cacheKey, result);
    if (this.roiOcrCache.size > this.ocrCacheLimit) {
      this.roiOcrCache.delete(this.roiOcrCache.keys().next().value);
    }
    return result;
  }

  /** 在指定 ROI 内执行批量模板匹配，自动将结果坐标映射回整帧。 */
  async matchRoiTemplates(packet, roi, templates, method = 'template') {
    const rect = resolveRoiRect(roi, packet);
    return await this.matcher.matchAll(packet.image, templates, method, { roi: rect });
  }

  /** 在指定 ROI 内执行多目标 NMS 模板匹配。 */
  async matchRoiMany(packet, roi, template, options = {}) {
    const rect = resolveRoiRect(roi, packet);
    return await this.matcher.matchMany(packet.image, template, { ...options, roi: rect });
  }

  clearCaches() {
    this.roiOcrCache.clear();
    this.matcher.clear?.();
  }
}
