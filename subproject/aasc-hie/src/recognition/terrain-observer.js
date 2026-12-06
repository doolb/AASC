const DEFAULT_OBSTACLE_LABELS = [
  'obstacle', 'wall', 'blocker', 'blocked', 'rock', 'tree', 'pillar', 'fence',
  'building', 'car', 'truck', 'bus', 'bench', 'chair', 'couch', 'potted plant',
];

const finite = (value) => value !== undefined && value !== null && Number.isFinite(Number(value));

const makeSector = () => ({ blocked: false, cliff: false, clearance: 1, obstacleCount: 0, minDepth: undefined });

/**
 * 3D / 2.5D 实时地形与局部障碍观测器（双输入架构）：
 * - 输入 1（现已就绪）：YOLO 检测框，按底边 y 占比估算近景距离并投影到左/中/右三扇区；
 * - 输入 2（可选预留）：DepthSource 深度图，支持近障与悬崖/深坑阻断融合。
 */
export class TerrainObserver {
  constructor(options = {}) {
    this.obstacleLabels = new Set(
      (options.obstacleLabels ?? DEFAULT_OBSTACLE_LABELS).map((label) => String(label).trim().toLowerCase()),
    );
    this.nearBottomRatio = Math.max(0.1, Math.min(0.99, Number(options.nearBottomRatio ?? 0.62)));
    this.blockClearanceThreshold = Math.max(0.05, Math.min(0.95, Number(options.blockClearanceThreshold ?? 0.35)));
    this.minConfidence = Math.max(0, Math.min(1, Number(options.minConfidence ?? 0.25)));
    this.projectionMaxRange = Math.max(1, Number(options.projectionMaxRange ?? 20));
    this.horizontalFovRad = Number(options.horizontalFovRad ?? (Math.PI / 3)); // 默认 60° 水平视场角
  }

  observe(input = {}) {
    const width = Math.max(1, Number(input.imageWidth ?? 1));
    const height = Math.max(1, Number(input.imageHeight ?? 1));
    const detections = Array.isArray(input.detections) ? input.detections : [];
    const sectors = { left: makeSector(), center: makeSector(), right: makeSector() };
    const obstacles = [];

    const hasPose = input.position && finite(input.position.x) && finite(input.position.z);
    const yaw = finite(input.yaw) ? Number(input.yaw) : 0;

    for (const det of detections) {
      if (!det || typeof det !== 'object') continue;
      const conf = finite(det.confidence) ? Number(det.confidence) : 1;
      if (conf < this.minConfidence) continue;
      const label = String(det.label ?? det.className ?? '').trim().toLowerCase();
      const isObstacle = input.treatAllAsObstacles === true || this.obstacleLabels.has(label);
      if (!isObstacle) continue;

      const bbox = Array.isArray(det.bbox) && det.bbox.length >= 4
        ? det.bbox
        : [Number(det.left ?? 0), Number(det.top ?? 0), Number(det.right ?? 0) - Number(det.left ?? 0), Number(det.bottom ?? 0) - Number(det.top ?? 0)];
      const [bx, by, bw, bh] = bbox.map(Number);
      if (![bx, by, bw, bh].every(Number.isFinite) || bw <= 0 || bh <= 0) continue;

      const centerXRatio = Math.max(0, Math.min(1, (bx + bw / 2) / width));
      const bottomYRatio = Math.max(0, Math.min(1, (by + bh) / height));
      // 越接近屏幕底部表示越近，净空 clearance 越小
      const clearance = Math.max(0, Math.min(1, 1 - Math.max(0, bottomYRatio - 0.2) / 0.8));

      const sectorKey = centerXRatio < (1 / 3) ? 'left' : (centerXRatio > (2 / 3) ? 'right' : 'center');
      const sec = sectors[sectorKey];
      sec.obstacleCount += 1;
      if (clearance < sec.clearance) sec.clearance = clearance;
      if (bottomYRatio >= this.nearBottomRatio || clearance <= this.blockClearanceThreshold) {
        sec.blocked = true;
      }

      if (hasPose) {
        const dist = Math.max(1, clearance * this.projectionMaxRange);
        const angle = yaw + (centerXRatio - 0.5) * this.horizontalFovRad;
        obstacles.push({
          region: 'obstacle',
          label: label || 'obstacle',
          confidence: conf,
          sector: sectorKey,
          distance: dist,
          position: {
            x: Number(input.position.x) + Math.sin(angle) * dist,
            z: Number(input.position.z) + Math.cos(angle) * dist,
            ...(finite(input.position.y) ? { y: Number(input.position.y) } : {}),
          },
        });
      }
    }

    // 融合可选深度图（未来接入 Depth-Anything-V2 时零重构生效）
    const depth = input.depthMap;
    if (depth && depth.available !== false && typeof depth === 'object') {
      const depthSectors = depth.sectors ?? {};
      for (const key of ['left', 'center', 'right']) {
        const ds = depthSectors[key];
        if (!ds || typeof ds !== 'object') continue;
        if (finite(ds.clearance)) {
          sectors[key].clearance = Math.min(sectors[key].clearance, Math.max(0, Math.min(1, Number(ds.clearance))));
        }
        if (finite(ds.minDepth)) sectors[key].minDepth = Number(ds.minDepth);
        if (ds.cliff === true) {
          sectors[key].cliff = true;
          sectors[key].blocked = true;
        }
        if (ds.blocked === true || sectors[key].clearance <= this.blockClearanceThreshold) {
          sectors[key].blocked = true;
        }
      }
    }

    let preferredTurn = 'straight';
    if (sectors.center.blocked) {
      if (!sectors.left.blocked && (!sectors.right.blocked ? sectors.left.clearance >= sectors.right.clearance : true)) {
        preferredTurn = 'left';
      } else if (!sectors.right.blocked) {
        preferredTurn = 'right';
      } else {
        preferredTurn = 'back';
      }
    }

    return {
      sectors,
      preferredTurn,
      obstacles,
      hasObstacle: sectors.left.blocked || sectors.center.blocked || sectors.right.blocked,
    };
  }
}
