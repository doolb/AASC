import { createHash } from 'node:crypto';
import { decodeCapturedImage, decodeImage } from './image-decoder.js';
import { getOpenCv } from './opencv-runtime.js';

const noMatch = (method) => ({ score: 0, rect: null, matched: false, method });
const DEFAULT_MAX_CACHE_ENTRIES = 128;

const isDecodedImage = (value) => Boolean(
  value && typeof value === 'object'
  && Number.isInteger(value.width) && value.width > 0
  && Number.isInteger(value.height) && value.height > 0
  && (value.data instanceof Uint8Array || Buffer.isBuffer(value.data))
);

const toGrayMat = (cv, image) => {
  const rgba = new cv.Mat(image.height, image.width, cv.CV_8UC4);
  rgba.data.set(image.data);
  const gray = new cv.Mat();
  try {
    cv.cvtColor(rgba, gray, cv.COLOR_RGBA2GRAY);
    return gray;
  } catch (error) {
    gray.delete();
    throw new Error('failed to convert image to grayscale', { cause: error });
  } finally {
    rgba.delete();
  }
};

/** 裁剪灰度 Mat 的 ROI 子区域，并返回偏移坐标。 */
const sliceGrayRoi = (cv, frame, roi) => {
  if (!roi) return { mat: frame, offsetX: 0, offsetY: 0, owned: false };
  const x = Math.max(0, Math.min(frame.cols - 1, Math.floor(roi.x)));
  const y = Math.max(0, Math.min(frame.rows - 1, Math.floor(roi.y)));
  const width = Math.max(1, Math.min(frame.cols - x, Math.ceil(roi.width)));
  const height = Math.max(1, Math.min(frame.rows - y, Math.ceil(roi.height)));
  const sub = frame.roi(new cv.Rect(x, y, width, height));
  return { mat: sub, offsetX: x, offsetY: y, owned: true };
};

const thresholdFor = (template) => {
  const value = template?.descriptor?.threshold ?? template?.threshold ?? 0.8;
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error('image match threshold must be between 0 and 1');
  }
  return value;
};

const templateMatch = (cv, frame, template, threshold, offsetX = 0, offsetY = 0) => {
  if (template.cols > frame.cols || template.rows > frame.rows) return noMatch('template');
  const result = new cv.Mat();
  try {
    cv.matchTemplate(frame, template, result, cv.TM_CCOEFF_NORMED);
    const extrema = cv.minMaxLoc(result);
    const score = Number(extrema.maxVal);
    const rect = {
      x: Number(extrema.maxLoc.x) + offsetX,
      y: Number(extrema.maxLoc.y) + offsetY,
      width: template.cols,
      height: template.rows,
    };
    const matched = Number.isFinite(score) && score >= threshold;
    return { score, rect: matched ? rect : null, matched, method: 'template' };
  } catch (error) {
    throw new Error('OpenCV template matching failed', { cause: error });
  } finally {
    result.delete();
  }
};

/** 计算两个矩形的交并比（IoU），用于多目标匹配 NMS 去重。 */
const rectIou = (a, b) => {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.width, b.x + b.width);
  const y2 = Math.min(a.y + a.height, b.y + b.height);
  if (x2 <= x1 || y2 <= y1) return 0;
  const inter = (x2 - x1) * (y2 - y1);
  return inter / (a.width * a.height + b.width * b.height - inter);
};

/** 在整张或 ROI 灰度图上执行多目标模板匹配并按 IoU 进行 NMS 抑制。 */
const templateMatchMany = (cv, frame, template, threshold, {
  offsetX = 0, offsetY = 0, maxMatches = 20, iouThreshold = 0.3,
} = {}) => {
  if (template.cols > frame.cols || template.rows > frame.rows) return [];
  const result = new cv.Mat();
  try {
    cv.matchTemplate(frame, template, result, cv.TM_CCOEFF_NORMED);
    const data = result.data32F;
    const cols = result.cols;
    const rows = result.rows;
    const raw = [];
    for (let y = 0; y < rows; y += 1) {
      const rowOffset = y * cols;
      for (let x = 0; x < cols; x += 1) {
        const score = Number(data[rowOffset + x]);
        if (Number.isFinite(score) && score >= threshold) {
          raw.push({
            score,
            rect: { x: x + offsetX, y: y + offsetY, width: template.cols, height: template.rows },
            matched: true,
            method: 'template',
          });
        }
      }
    }
    raw.sort((left, right) => right.score - left.score);
    const kept = [];
    for (const candidate of raw) {
      if (kept.length >= maxMatches) break;
      if (kept.some((existing) => rectIou(existing.rect, candidate.rect) >= iouThreshold)) continue;
      kept.push(candidate);
    }
    return kept;
  } catch (error) {
    throw new Error('OpenCV multi-template matching failed', { cause: error });
  } finally {
    result.delete();
  }
};

const median = (values) => {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

const orbMatch = (cv, frame, template, threshold, offsetX = 0, offsetY = 0) => {
  const orb = new cv.ORB(500);
  const emptyMask = new cv.Mat();
  const frameKeypoints = new cv.KeyPointVector();
  const templateKeypoints = new cv.KeyPointVector();
  const frameDescriptors = new cv.Mat();
  const templateDescriptors = new cv.Mat();
  const matches = new cv.DMatchVector();
  try {
    orb.detectAndCompute(frame, emptyMask, frameKeypoints, frameDescriptors);
    orb.detectAndCompute(template, emptyMask, templateKeypoints, templateDescriptors);
    if (frameDescriptors.rows === 0 || templateDescriptors.rows === 0) return noMatch('orb');
    const matcher = new cv.BFMatcher(cv.NORM_HAMMING, false);
    matcher.match(templateDescriptors, frameDescriptors, matches);
    const good = [];
    for (let index = 0; index < matches.size(); index += 1) {
      const match = matches.get(index);
      if (match.distance > 80) continue;
      const source = templateKeypoints.get(match.queryIdx).pt;
      const target = frameKeypoints.get(match.trainIdx).pt;
      good.push({ distance: Number(match.distance), x: target.x - source.x, y: target.y - source.y });
    }
    if (!good.length) return noMatch('orb');
    const score = Math.max(0, 1 - (good.reduce((sum, item) => sum + item.distance, 0) / good.length) / 256);
    const rect = {
      x: Math.round(median(good.map((item) => item.x))) + offsetX,
      y: Math.round(median(good.map((item) => item.y))) + offsetY,
      width: template.cols,
      height: template.rows,
    };
    return { score, rect: score >= threshold ? rect : null, matched: score >= threshold, method: 'orb' };
  } catch (error) {
    throw new Error('OpenCV ORB matching failed', { cause: error });
  } finally {
    matches.delete();
    templateDescriptors.delete();
    frameDescriptors.delete();
    templateKeypoints.delete();
    frameKeypoints.delete();
    emptyMask.delete();
    orb.delete();
  }
};

/**
 * 基于 OpenCV WASM 的图像匹配器。
 * 支持单峰/多目标 NMS 匹配、ROI 局部匹配、RGBA/Buffer 双输入及 SHA-256 有界 LRU 模板缓存。
 */
export class OpenCvImageMatcher {
  templateCache = new Map();

  constructor(options = {}) {
    this.maxCacheEntries = Math.max(8, Number(options.maxCacheEntries ?? DEFAULT_MAX_CACHE_ENTRIES));
  }

  async match(frameInput, template, method = 'template', options = {}) {
    const cv = await getOpenCv();
    const image = isDecodedImage(frameInput) ? frameInput : decodeCapturedImage(frameInput);
    const frame = toGrayMat(cv, image);
    const sliced = sliceGrayRoi(cv, frame, options.roi ?? template?.roi);
    try {
      return await this.matchWithFrameMat(cv, sliced.mat, template, method, sliced.offsetX, sliced.offsetY);
    } finally {
      if (sliced.owned) sliced.mat.delete();
      frame.delete();
    }
  }

  async matchAll(frameInput, templates, method = 'template', options = {}) {
    const cv = await getOpenCv();
    const image = isDecodedImage(frameInput) ? frameInput : decodeCapturedImage(frameInput);
    const frame = toGrayMat(cv, image);
    try {
      return await Promise.all(templates.map(async (template) => {
        const sliced = sliceGrayRoi(cv, frame, template?.roi ?? options.roi);
        try {
          return await this.matchWithFrameMat(cv, sliced.mat, template, method, sliced.offsetX, sliced.offsetY);
        } finally {
          if (sliced.owned) sliced.mat.delete();
        }
      }));
    } finally {
      frame.delete();
    }
  }

  /** 同屏定位多个重复按钮或网格卡片（带 NMS 去重）。 */
  async matchMany(frameInput, template, options = {}) {
    const cv = await getOpenCv();
    const image = isDecodedImage(frameInput) ? frameInput : decodeCapturedImage(frameInput);
    const frame = toGrayMat(cv, image);
    const sliced = sliceGrayRoi(cv, frame, options.roi ?? template?.roi);
    try {
      const templateMat = await this.loadTemplateMat(cv, template);
      const threshold = thresholdFor(template);
      return templateMatchMany(cv, sliced.mat, templateMat, threshold, {
        offsetX: sliced.offsetX,
        offsetY: sliced.offsetY,
        maxMatches: options.maxMatches ?? 20,
        iouThreshold: options.iouThreshold ?? 0.3,
      });
    } finally {
      if (sliced.owned) sliced.mat.delete();
      frame.delete();
    }
  }

  clear() {
    for (const entry of this.templateCache.values()) {
      entry.disposed = true;
      if (entry.mat && typeof entry.mat.delete === 'function') {
        entry.mat.delete();
        entry.mat = null;
      }
    }
    this.templateCache.clear();
  }

  async matchWithFrameMat(cv, frame, template, method, offsetX = 0, offsetY = 0) {
    const templateMat = await this.loadTemplateMat(cv, template);
    const threshold = thresholdFor(template);
    return method === 'orb'
      ? orbMatch(cv, frame, templateMat, threshold, offsetX, offsetY)
      : templateMatch(cv, frame, templateMat, threshold, offsetX, offsetY);
  }

  evictIfNeeded() {
    while (this.templateCache.size > this.maxCacheEntries) {
      const oldestKey = this.templateCache.keys().next().value;
      const entry = this.templateCache.get(oldestKey);
      this.templateCache.delete(oldestKey);
      if (entry) {
        entry.disposed = true;
        if (entry.mat && typeof entry.mat.delete === 'function') {
          entry.mat.delete();
          entry.mat = null;
        }
      }
    }
  }

  loadTemplateMat(cv, template) {
    const filePath = template?.descriptor?.filePath ?? template?.filePath ?? 'template.png';
    const bytes = Buffer.from(template.buffer);
    const digest = createHash('sha256').update(bytes).digest('hex');
    const cacheKey = `${filePath}:${digest}`;
    const existing = this.templateCache.get(cacheKey);
    if (existing) {
      // LRU 刷新访问顺序
      this.templateCache.delete(cacheKey);
      this.templateCache.set(cacheKey, existing);
      return existing.promise;
    }
    const entry = { mat: null, disposed: false, promise: null };
    entry.promise = Promise.resolve()
      .then(() => toGrayMat(cv, decodeImage(bytes, filePath)))
      .then((mat) => {
        entry.mat = mat;
        if (entry.disposed) {
          mat.delete();
          entry.mat = null;
          throw new Error('OpenCV template cache entry was cleared while loading');
        }
        return mat;
      })
      .catch((error) => {
        if (this.templateCache.get(cacheKey) === entry) this.templateCache.delete(cacheKey);
        throw error;
      });
    this.templateCache.set(cacheKey, entry);
    this.evictIfNeeded();
    return entry.promise;
  }
}
