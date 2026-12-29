/** 角色定位基础切人权重表。 */
const ROLE_BASE_SCORES = new Map([
  ['Healer', 220],
  ['SubDps', 200],
  ['MainDps', 180],
]);

/**
 * 表驱动队伍切人评分规划器（洁净室实现）。
 * 综合终结技就绪、增益失效、定位权重、切人冷却与最久未登场时间计算最优切换目标。
 */
export class PrioritySwitchPlanner {
  constructor(options = {}) {
    this.minSwitchScore = Number(options.minSwitchScore ?? 150);
    this.ultBonus = Number(options.ultBonus ?? 180);
    this.expiredBuffBonus = Number(options.expiredBuffBonus ?? 120);
    this.idleWeightPerSec = Number(options.idleWeightPerSec ?? 10);
    this.maxIdleBonus = Number(options.maxIdleBonus ?? 120);
    this.healerLowHpThreshold = Number(options.healerLowHpThreshold ?? 0.45);
    this.healerEmergencyBonus = Number(options.healerEmergencyBonus ?? 400);
  }

  /** 为单个候补槽位计算切入评分与可解释明细。 */
  scoreSlot(slot, obs, state, clock) {
    if (!slot || !slot.alive || slot.index === state.currentSlot) return null;
    if (state.onSwitchCooldown(slot.index, clock)) return null;

    const breakdown = [];
    const base = ROLE_BASE_SCORES.get(slot.role) ?? 150;
    breakdown.push(['role', base]);

    if (slot.ultReady) breakdown.push(['ult-ready', this.ultBonus]);

    if (slot.buffExpiresAt > 0 && clock.now() >= slot.buffExpiresAt) {
      breakdown.push(['buff-expired', this.expiredBuffBonus]);
    }

    if (slot.role === 'Healer' && Number.isFinite(obs.selfHealthRatio) && obs.selfHealthRatio <= this.healerLowHpThreshold) {
      breakdown.push(['healer-emergency', this.healerEmergencyBonus]);
    }

    const idleSec = slot.lastSwitchInAt < 0 ? 12 : clock.elapsedSince(slot.lastSwitchInAt) / 1000;
    const idleBonus = Math.min(this.maxIdleBonus, Math.floor(idleSec * this.idleWeightPerSec));
    if (idleBonus > 0) breakdown.push(['idle', idleBonus]);

    const total = breakdown.reduce((sum, [, val]) => sum + val, 0);
    return { slotIndex: slot.index, score: total, breakdown };
  }

  /** 选择最佳切入槽位；若无槽位高于阈值则返回 null（保持当前角色继续站场）。 */
  pickSwitchTarget(obs, state, clock) {
    const scored = state.slots
      .map((slot) => this.scoreSlot(slot, obs, state, clock))
      .filter((item) => item && item.score >= this.minSwitchScore)
      .sort((a, b) => b.score - a.score || a.slotIndex - b.slotIndex);
    return scored[0] ?? null;
  }
}
