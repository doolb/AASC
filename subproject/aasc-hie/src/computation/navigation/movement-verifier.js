const norm = (point) => Math.hypot(point.x, point.z);
const delta = (position, origin) => ({ x: position.x - origin.x, z: position.z - origin.z });
const validPoint = (point) => Number.isFinite(point?.x) && Number.isFinite(point?.z);

// 位移使用同一坐标系，按键前的两个样本用于估算静止时的定位误差。
export const verifyMovement = (samples, { startedAt, releasedAt, direction, minProgress = 2, maxGapMs = 450, settlingMs = 80 }) => {
  if (!Number.isFinite(startedAt) || !Number.isFinite(releasedAt) || releasedAt <= startedAt
    || samples.some((sample, index) => !validPoint(sample.position) || !Number.isFinite(sample.observedAt)
      || (index && sample.observedAt <= samples[index - 1].observedAt))) {
    return { status: 'unknown', reason: 'invalid-motion-samples' };
  }
  const baseline = samples.filter((sample) => sample.observedAt < startedAt).slice(-2);
  const track = samples.filter((sample) => sample.observedAt >= startedAt);
  const settled = track.filter((sample) => sample.observedAt >= releasedAt + settlingMs).slice(-2);
  if (baseline.length < 2 || settled.length < 2 || !track.some((sample) => sample.observedAt < releasedAt)
    || track.some((sample, index) => sample.observedAt - (track[index - 1] ?? baseline[1]).observedAt > maxGapMs)) {
    return { status: 'unknown', reason: 'incomplete-motion-track' };
  }
  const origin = baseline[1].position;
  const jitter = norm(delta(baseline[0].position, origin));
  if (jitter > minProgress / 2) return { status: 'unknown', reason: 'unstable-motion-baseline' };
  const near = Math.max(0.65, jitter * 2);
  const threshold = Math.max(minProgress, near * 2);
  // 有标定的输入方向时只计算沿该方向的进度，否则按固定按键期间离起点的距离计算。
  const project = (point) => {
    const offset = delta(point, origin);
    if (!validPoint(direction) || !norm(direction)) return norm(offset);
    return (offset.x * direction.x + offset.z * direction.z) / norm(direction);
  };
  const peak = track.reduce((best, sample) => project(sample.position) > project(best.position) ? sample : best, baseline[1]);
  const end = settled.at(-1);
  const peakProgress = project(peak.position);
  const progress = project(end.position);
  const detail = { start: baseline[1], peak, end, peakProgress, progress };
  if (peakProgress >= threshold && settled.every((sample) => (
    sample.observedAt > peak.observedAt && norm(delta(sample.position, origin)) <= near
  ))) return { ...detail, status: 'rollback' };
  if (norm(delta(settled[0].position, end.position)) > near) {
    return { ...detail, status: 'unknown', reason: 'movement-still-changing' };
  }
  if (peakProgress - progress >= threshold) return { ...detail, status: 'regressed' };
  if (progress >= threshold) return { ...detail, status: 'progress' };
  if (track.every((sample) => norm(delta(sample.position, origin)) <= near)) return { ...detail, status: 'stalled' };
  return { ...detail, status: 'unknown', reason: 'movement-below-confidence' };
};
