import { readFile } from 'node:fs/promises';
import { decodeCapturedImage } from './image-decoder.js';
import { getOpenCv } from './opencv-runtime.js';

const assetDir = new URL('../../data/navmesh/surveys/endfield-yinglongguan-templates/', import.meta.url);
const mapAnchors = [
  { name: 'map-landmark-1', x: 472, y: 178, width: 47, height: 42 },
  { name: 'map-landmark-2', x: 582, y: 286, width: 53, height: 36 },
];
const hud = { name: 'world-hud', x: 47, y: 24, width: 95, height: 23 };
const playerArea = { x: 513, z: 341, width: 42, height: 40 };
const playerMargin = 9;

export const isEndfieldProbePosition = ({ x, z }) => x >= playerArea.x + playerMargin
  && x <= playerArea.x + playerArea.width - playerMargin
  && z >= playerArea.z + playerMargin
  && z <= playerArea.z + playerArea.height - playerMargin;
const minimapPatches = [];
for (const y of [68, 80, 93, 119, 132, 144]) {
  for (const x of [65, 78, 91, 104, 117, 130, 143]) {
    const radius = Math.hypot(x - 104, y - 106);
    if (radius >= 20 && radius <= 41) minimapPatches.push({ x: x - 8, y: y - 8, width: 16, height: 16 });
  }
}

const subpixelShift = (values, index, stride) => {
  const curvature = values[index - stride] + values[index + stride] - 2 * values[index];
  return curvature < -1e-6 ? (values[index - stride] - values[index + stride]) / (2 * curvature) : 0;
};

const median = (values) => {
  const sorted = [...values].sort((left, right) => left - right);
  return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2;
};

const gray = (cv, image) => {
  const rgba = cv.matFromArray(image.height, image.width, cv.CV_8UC4, image.data);
  const output = new cv.Mat();
  try {
    cv.cvtColor(rgba, output, cv.COLOR_RGBA2GRAY);
    return output;
  } catch (error) {
    output.delete();
    throw error;
  } finally {
    rgba.delete();
  }
};

const frameImage = (frame) => {
  const image = decodeCapturedImage(frame.buffer);
  if (image.width !== 1280 || image.height !== 800) throw new Error('endfield-frame-size-unsupported');
  return image;
};

const match = (cv, frame, template, rect, padding, subpixel = false) => {
  const { x, y, width, height } = rect;
  const search = frame.roi(new cv.Rect(x - padding, y - padding, width + 2 * padding, height + 2 * padding));
  const result = new cv.Mat();
  try {
    cv.matchTemplate(search, template, result, cv.TM_CCOEFF_NORMED);
    const { maxVal, maxLoc } = cv.minMaxLoc(result);
    const atEdge = maxLoc.x === 0 || maxLoc.x === 2 * padding || maxLoc.y === 0 || maxLoc.y === 2 * padding;
    if (!subpixel || atEdge) return { confidence: maxVal, x: maxLoc.x - padding, z: maxLoc.y - padding, atEdge };
    const index = maxLoc.y * result.cols + maxLoc.x;
    return {
      confidence: maxVal,
      x: maxLoc.x - padding + subpixelShift(result.data32F, index, 1),
      z: maxLoc.y - padding + subpixelShift(result.data32F, index, result.cols),
    };
  } finally {
    search.delete();
    result.delete();
  }
};

const inRange = (cv, frame, from, to) => {
  const lower = new cv.Mat(frame.rows, frame.cols, frame.type(), from);
  const upper = new cv.Mat(frame.rows, frame.cols, frame.type(), to);
  const output = new cv.Mat();
  try {
    cv.inRange(frame, lower, upper, output);
    return output;
  } catch (error) {
    output.delete();
    throw error;
  } finally {
    lower.delete();
    upper.delete();
  }
};

const findPlayer = (cv, rgb, shift) => {
  const { x: mapX, z: mapZ, width: areaWidth, height: areaHeight } = playerArea;
  const roi = rgb.roi(new cv.Rect(mapX + shift.x, mapZ + shift.z, areaWidth, areaHeight));
  const hsv = new cv.Mat();
  const labels = new cv.Mat();
  const stats = new cv.Mat();
  const centers = new cv.Mat();
  let white;
  let gold;
  try {
    cv.cvtColor(roi, hsv, cv.COLOR_RGB2HSV);
    white = inRange(cv, hsv, [0, 0, 195, 0], [180, 75, 255, 0]);
    gold = inRange(cv, hsv, [15, 85, 100, 0], [43, 255, 255, 0]);
    const components = cv.connectedComponentsWithStats(white, labels, stats, centers);
    const players = [];
    for (let index = 1; index < components; index += 1) {
      const [x, y, width, height, area] = stats.data32S.subarray(5 * index, 5 * index + 5);
      if (area < 55 || area > 155 || width < 9 || height < 9) continue;
      const x1 = Math.max(0, x - 3);
      const y1 = Math.max(0, y - 3);
      const tile = gold.roi(new cv.Rect(x1, y1, Math.min(areaWidth, x + width + 3) - x1, Math.min(areaHeight, y + height + 3) - y1));
      try {
        if (cv.countNonZero(tile) >= 60) {
          players.push({ x: centers.data64F[2 * index] + mapX, z: centers.data64F[2 * index + 1] + mapZ });
        }
      } finally {
        tile.delete();
      }
    }
    return players.length === 1 ? players[0] : undefined;
  } finally {
    for (const mat of [roi, hsv, labels, stats, centers, white, gold]) mat?.delete();
  }
};

export class EndfieldMapTracker {
  static async create() {
    const [cv, assets] = await Promise.all([
      getOpenCv(),
      Promise.all([...mapAnchors, hud].map(({ name }) => readFile(new URL(name + '.png', assetDir)))),
    ]);
    return new EndfieldMapTracker(cv, assets.map((buffer) => gray(cv, decodeCapturedImage(buffer))));
  }

  constructor(cv, templates) {
    this.cv = cv;
    this.templates = templates;
  }

  mapFix(frame) {
    const cv = this.cv;
    const image = frameImage(frame);
    const rgba = cv.matFromArray(image.height, image.width, cv.CV_8UC4, image.data);
    const normalized = new cv.Mat();
    const rgb = new cv.Mat();
    const mono = new cv.Mat();
    try {
      cv.resize(rgba, normalized, new cv.Size(960, 600), 0, 0, cv.INTER_AREA);
      cv.cvtColor(normalized, mono, cv.COLOR_RGBA2GRAY);
      const anchors = mapAnchors.map((rect, index) => match(cv, mono, this.templates[index], rect, 9));
      const [first, second] = anchors;
      const confidence = Math.min(first.confidence, second.confidence);
      if (confidence < 0.86 || Math.hypot(first.x - second.x, first.z - second.z) > 2) return undefined;
      const shift = { x: Math.round((first.x + second.x) / 2), z: Math.round((first.z + second.z) / 2) };
      cv.cvtColor(normalized, rgb, cv.COLOR_RGBA2RGB);
      const position = findPlayer(cv, rgb, shift);
      return position ? { position, confidence, observedAt: frame.observedAt, shift } : undefined;
    } finally {
      for (const mat of [rgba, normalized, rgb, mono]) mat.delete();
    }
  }

  worldImage(frame) {
    // 同一帧会供短步核验和多个关键帧匹配共用，只解码一次以保持步中采样频率。
    if (this.worldCache?.buffer === frame.buffer) return this.worldCache.image?.clone();
    this.worldCache?.image?.delete();
    this.worldCache = { buffer: frame.buffer };
    const image = frameImage(frame);
    const mono = gray(this.cv, image);
    try {
      const { confidence } = match(this.cv, mono, this.templates[2], hud, 2);
      if (confidence < 0.92) return undefined;
      this.worldCache.image = mono.clone();
      return mono.clone();
    } finally {
      mono.delete();
    }
  }

  minimapPosition(reference, frame) {
    const cv = this.cv;
    const current = this.worldImage(frame);
    if (!current) return undefined;
    const average = new cv.Mat();
    const deviation = new cv.Mat();
    try {
      const shifts = [];
      for (const rect of minimapPatches) {
        const patch = reference.roi(new cv.Rect(rect.x, rect.y, rect.width, rect.height));
        try {
          cv.meanStdDev(patch, average, deviation);
          if (deviation.data64F[0] < 6) continue;
          const hit = match(cv, current, patch, rect, 9, true);
          if (!hit.atEdge && hit.confidence >= 0.83) shifts.push(hit);
        } finally {
          patch.delete();
        }
      }
      if (shifts.length < 6) return undefined;
      const center = { x: median(shifts.map(({ x }) => x)), z: median(shifts.map(({ z }) => z)) };
      const votes = shifts.filter(({ x, z }) => Math.hypot(x - center.x, z - center.z) <= 1.15);
      if (votes.length < Math.max(6, Math.ceil(shifts.length * 0.6))) return undefined;
      // 小地图固定角色在中央，地形平移与角色实际位移方向相反。
      return {
        position: { x: -median(votes.map(({ x }) => x)), z: -median(votes.map(({ z }) => z)) },
        confidence: median(votes.map(({ confidence }) => confidence)),
        observedAt: frame.observedAt,
      };
    } finally {
      for (const mat of [current, average, deviation]) mat.delete();
    }
  }

  close() {
    this.worldCache?.image?.delete();
    this.worldCache = undefined;
    for (const template of this.templates) template.delete();
  }
}
