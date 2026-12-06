const clone = (value) => {
  if (Array.isArray(value)) return value.map(clone);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clone(item)]));
  return value;
};

const finite = (value) => value !== undefined && value !== null && Number.isFinite(Number(value));
const finitePosition = (value) => value && finite(value.x) && finite(value.z);

const normalizeAngle = (angle) => {
  let a = Number(angle);
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
};

const extractYaw = (observation) => {
  const raw = observation.yaw ?? observation.map?.yaw ?? observation.minimap?.yaw ?? observation.camera?.yaw;
  return finite(raw) ? normalizeAngle(Number(raw)) : undefined;
};

/** 运行时位姿估计器：支持直接定位、多地标加权定位、航位推算、朝向 yaw 融合与卡墙检测。 */
export class Localizer {
  constructor(options = {}) {
    this.lostFrameLimit = Math.max(1, Number(options.lostFrameLimit ?? 3));
    this.stuckFrameLimit = Math.max(1, Number(options.stuckFrameLimit ?? 3));
    this.stuckEpsilon = Math.max(0, Number(options.stuckEpsilon ?? 1.0));
    this.last = undefined;
    this.lostFrames = 0;
    this.stuckFrames = 0;
  }

  update(observation = {}, map = {}) {
    const observedYaw = extractYaw(observation);
    const moving = observation.moving === true;

    const direct = observation.position ?? observation.map?.position ?? observation.minimap?.position;
    if (finitePosition(direct)) {
      return this.accept(direct, Number(observation.confidence ?? 1), 'direct', observation.observedAt, observedYaw, moving);
    }

    const observedLandmarks = observation.landmarks ?? observation.map?.landmarks ?? [];
    const configured = map.landmarks ?? [];
    let sumX = 0;
    let sumZ = 0;
    let sumY = 0;
    let hasY = false;
    let weightSum = 0;
    let matchedCount = 0;
    for (const observed of observedLandmarks) {
      const known = configured.find((landmark) => landmark?.id === observed?.id);
      if (!known || !finitePosition(known.position)) continue;
      const w = Math.max(0.05, Math.min(1, finite(observed.confidence) ? Number(observed.confidence) : 1));
      const estX = finite(observed.offset?.x) ? Number(known.position.x) - Number(observed.offset.x) : Number(known.position.x);
      const estZ = finite(observed.offset?.z) ? Number(known.position.z) - Number(observed.offset.z) : Number(known.position.z);
      sumX += estX * w;
      sumZ += estZ * w;
      if (finite(known.position.y)) {
        const estY = finite(observed.offset?.y) ? Number(known.position.y) - Number(observed.offset.y) : Number(known.position.y);
        sumY += estY * w;
        hasY = true;
      }
      weightSum += w;
      matchedCount += 1;
    }
    if (matchedCount > 0 && weightSum > 0) {
      const pos = { x: sumX / weightSum, z: sumZ / weightSum, ...(hasY ? { y: sumY / weightSum } : {}) };
      const conf = Math.min(1, weightSum / matchedCount);
      return this.accept(pos, conf, matchedCount > 1 ? 'multi-landmark' : 'landmark', observation.observedAt, observedYaw, moving);
    }

    const motion = observation.motion ?? observation.map?.motion;
    if (this.last && motion?.available && finitePosition(motion.velocity)) {
      const seconds = Number(motion.durationMs ?? 0) / 1000;
      if (seconds > 0) {
        const vx = Number(motion.velocity.x);
        const vz = Number(motion.velocity.z);
        const motionYaw = (Math.hypot(vx, vz) > 1e-4) ? Math.atan2(vx, vz) : observedYaw;
        const nextPos = {
          x: this.last.position.x + vx * seconds,
          z: this.last.position.z + vz * seconds,
          ...(finite(this.last.position.y) && finite(motion.velocity.y)
            ? { y: this.last.position.y + Number(motion.velocity.y) * seconds }
            : (finite(this.last.position.y) ? { y: this.last.position.y } : {})),
        };
        return this.accept(nextPos, 0.7, 'motion', observation.observedAt, observedYaw ?? motionYaw, moving);
      }
    }

    this.lostFrames += 1;
    if (moving) this.stuckFrames += 1;
    const confidence = Math.max(0, 1 - this.lostFrames / this.lostFrameLimit);
    return {
      available: false,
      method: 'lost',
      position: this.last?.position ? clone(this.last.position) : undefined,
      ...(this.last?.yaw !== undefined ? { yaw: this.last.yaw } : {}),
      confidence,
      lostFrames: this.lostFrames,
      stuck: this.stuckFrames >= this.stuckFrameLimit,
      stuckFrames: this.stuckFrames,
      requiresStop: this.lostFrames >= this.lostFrameLimit,
    };
  }

  accept(position, confidence, method, observedAt, yaw = undefined, moving = false) {
    const normalized = { x: Number(position.x), z: Number(position.z), ...(position.y === undefined ? {} : { y: Number(position.y) }) };
    if (moving && this.last) {
      const moved = Math.hypot(normalized.x - this.last.position.x, normalized.z - this.last.position.z);
      if (moved < this.stuckEpsilon) this.stuckFrames += 1;
      else this.stuckFrames = 0;
    } else if (!moving) {
      this.stuckFrames = 0;
    }
    const resolvedYaw = yaw !== undefined ? normalizeAngle(yaw) : this.last?.yaw;
    this.last = { position: normalized, yaw: resolvedYaw, observedAt };
    this.lostFrames = 0;
    return {
      available: true,
      method,
      position: clone(normalized),
      ...(resolvedYaw !== undefined ? { yaw: resolvedYaw } : {}),
      confidence: Math.max(0, Math.min(1, Number(confidence) || 0)),
      stuck: this.stuckFrames >= this.stuckFrameLimit,
      stuckFrames: this.stuckFrames,
      requiresStop: false,
    };
  }
}
