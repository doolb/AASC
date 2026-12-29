/**
 * 冻结时间补偿时钟（洁净室实现）。
 * 用于在战斗中扣除大招演出、切人冻结或卡肉时长，确保技能冷却与增益计时准确。
 */
export class FreezeAwareClock {
  constructor(options = {}) {
    this.nowFn = options.now ?? (() => Date.now());
    this.retentionMs = Math.max(5_000, Number(options.retentionMs ?? 60_000));
    this.startedAt = this.nowFn();
    this.freezes = [];
  }

  /** 重置战斗起点与冻结历史。 */
  reset(at = this.nowFn()) {
    this.startedAt = at;
    this.freezes = [];
  }

  /** 获取当前单调时间戳（毫秒）。 */
  now() {
    return this.nowFn();
  }

  /** 记录一段冻结/动画演出区间，供后续时间差计算扣除。 */
  recordFreeze(startMs, durationMs = -1, { minDurationMs = 100, kind = 'general' } = {}) {
    const current = this.nowFn();
    const resolvedDuration = durationMs < 0 ? current - startMs : durationMs;
    if (!Number.isFinite(startMs) || startMs <= 0 || !Number.isFinite(resolvedDuration) || resolvedDuration <= minDurationMs) {
      return false;
    }
    const cutoff = current - this.retentionMs;
    this.freezes = this.freezes.filter((entry) => entry.startMs >= cutoff);
    this.freezes.push({ startMs, durationMs: resolvedDuration, minDurationMs, kind });
    return true;
  }

  /** 计算从 startMs 到当前扣除冻结时长后的有效经过毫秒数。 */
  elapsedSince(startMs, { includeIntroFreeze = false } = {}) {
    if (!Number.isFinite(startMs) || startMs < 0) return Number.POSITIVE_INFINITY;
    const current = this.nowFn();
    let subtracted = 0;
    for (const entry of this.freezes) {
      if (startMs >= entry.startMs) continue;
      if (entry.kind === 'intro' && !includeIntroFreeze) continue;
      const base = entry.kind === 'intro' ? 0 : entry.minDurationMs;
      subtracted += Math.max(0, entry.durationMs - base);
    }
    return Math.max(0, current - startMs - subtracted);
  }

  /** 距离本场战斗开始经过的总有效毫秒数。 */
  elapsed(options) {
    return this.elapsedSince(this.startedAt, options);
  }
}
