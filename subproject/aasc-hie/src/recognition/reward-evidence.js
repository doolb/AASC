/** 只解析带活跃标签的分数，避免把活动日期、任务进度或奖励数量认作档位。 */
export function readActivity(text) {
  const match = String(text ?? '').match(/(?:日常活跃|日活跃|活跃度?|今日活跃)\s*[:：]?\s*(\d{1,4})(?!\d)/);
  return match ? Number(match[1]) : null;
}

// 线上识别和离线回放使用同一个判定函数。单独记录视觉状态，便于离线核对颜色和业务条件。
export function inspectGift(vision, packet, target, activity = null) {
  const sample = (color) => vision.measureColorRatio(packet, target.roi, color, { step: target.step ?? 1 });
  const ready = sample(target.color);
  const checked = target.claimedColor ? sample(target.claimedColor).ratio : 0;
  const blue = ready.ratio >= (target.minRatio ?? .12);
  const tick = checked >= (target.claimedMinRatio ?? .06);
  const visual = blue === tick ? 'unknown' : tick ? 'claimed' : 'claimable';
  let state = visual;
  if (Number.isFinite(target.activity)) {
    if (!Number.isFinite(activity)) state = 'unknown';
    if (activity != null && activity < target.activity) state = 'not-reached';
  }
  return {
    id: target.id, source: 'glow', label: target.label, roi: target.roi, ratio: ready.ratio, checkedRatio: checked,
    state, visual, activity, required: target.activity, observeOnly: target.observeOnly === true,
    point: target.clickPoint ?? {
      x: Math.floor(ready.rect.x + ready.rect.width / 2),
      y: Math.floor(ready.rect.y + ready.rect.height / 2),
    },
  };
}

export const pendingGift = (item) => item.state === 'claimable' && !item.observeOnly;
export const nearPoint = (a, b, packet) =>
  Math.abs(a.x - b.x) <= .055 * packet.width && Math.abs(a.y - b.y) <= .035 * packet.height;
