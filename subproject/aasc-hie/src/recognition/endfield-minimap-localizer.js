const distance = (left, right) => Math.hypot(left.x - right.x, left.z - right.z);
const offset = (left, right) => ({ x: left.x - right.x, z: left.z - right.z });

// 同一次游戏会话内使用大小地图的实际位移标定，避免将按键时长当作位置。
export class EndfieldMinimapLocalizer {
  constructor(tracker) {
    this.tracker = tracker;
    this.samples = [];
    this.keyframes = [];
    this.transform = undefined;
    this.uncertainty = 0;
  }

  calibrate(movement, start, end) {
    if (movement.status !== 'progress' || !movement.start || !movement.end) return;
    const mini = offset(movement.end.position, movement.start.position);
    if (Math.hypot(mini.x, mini.z) < 1.5) return;
    this.samples.push({ mini, map: offset(end, start) });
    this.samples = this.samples.slice(-16);
    if (this.samples.length < 4) return;
    this.transform = undefined;
    let xx = 0; let xz = 0; let zz = 0;
    const projection = { x: [0, 0], z: [0, 0] };
    for (const { mini: m, map: p } of this.samples) {
      xx += m.x * m.x; xz += m.x * m.z; zz += m.z * m.z;
      for (const axis of ['x', 'z']) {
        projection[axis][0] += m.x * p[axis];
        projection[axis][1] += m.z * p[axis];
      }
    }
    const determinant = xx * zz - xz * xz;
    if (determinant / (xx * zz) < 0.15 || !Number.isFinite(determinant) || determinant <= 0) return;
    const candidate = Object.fromEntries(['x', 'z'].map((axis) => {
      const [a, b] = projection[axis];
      return [axis, [(a * zz - b * xz) / determinant, (b * xx - a * xz) / determinant]];
    }));
    const errors = this.samples.map(({ mini, map }) => distance(this.project(mini, candidate), map));
    const rms = Math.sqrt(errors.reduce((sum, value) => sum + value * value, 0) / errors.length);
    const scale = Math.hypot(...candidate.x, ...candidate.z);
    if (rms > 0.8 || scale < 0.6 || scale > 2.5) return;
    this.transform = candidate;
    this.residual = rms;
  }

  project(point, transform = this.transform) {
    return Object.fromEntries(['x', 'z'].map((axis) => [
      axis, transform[axis][0] * point.x + transform[axis][1] * point.z,
    ]));
  }

  anchor(frame, position) {
    const image = this.tracker.worldImage(frame);
    if (!image) return false;
    this.closeFrames();
    this.keyframes.push({ image, position: { ...position }, observedAt: frame.observedAt });
    this.position = { ...position };
    this.observedAt = frame.observedAt;
    this.uncertainty = 0;
    return true;
  }

  update(frame) {
    if (!this.transform || !this.keyframes.length || frame.observedAt <= this.observedAt) return undefined;
    const reference = this.keyframes.at(-1);
    const hit = this.tracker.minimapPosition(reference.image, frame);
    if (!hit) return undefined;
    const displacement = this.project(hit.position);
    let position = { x: reference.position.x + displacement.x, z: reference.position.z + displacement.z };
    const travelled = distance(position, this.position);
    if (travelled > 4 || frame.observedAt - this.observedAt > 1800) return undefined;
    this.uncertainty += travelled * 0.035;
    let corrected = false;
    // 关键帧只在局部坐标邻近且纹理高度一致时参加校正，拒绝重复纹理的远距跳变。
    for (const key of this.keyframes.slice(0, -1).filter((key) => distance(key.position, position) < 3).slice(0, 2)) {
      const revisit = this.tracker.minimapPosition(key.image, frame);
      if (!revisit || revisit.confidence < 0.97) continue;
      const shift = this.project(revisit.position);
      const estimate = { x: key.position.x + shift.x, z: key.position.z + shift.z };
      if (distance(estimate, position) > 0.65) continue;
      position = estimate;
      corrected = true;
      break;
    }
    if (this.uncertainty > 0.65) return undefined;
    if (distance(position, reference.position) > 2.4) {
      const image = this.tracker.worldImage(frame);
      if (!image) return undefined;
      this.keyframes.push({ image, position: { ...position }, observedAt: frame.observedAt });
      if (this.keyframes.length > 12) this.keyframes.shift().image.delete();
    }
    this.position = position;
    this.observedAt = frame.observedAt;
    return { position, observedAt: frame.observedAt, confidence: hit.confidence, method: 'minimap', corrected, uncertainty: this.uncertainty };
  }

  closeFrames() {
    for (const key of this.keyframes) key.image.delete();
    this.keyframes = [];
  }

  close() { this.closeFrames(); }
}
