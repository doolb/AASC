/** 四元素法术附着异元素交叉反应表。 */
const ELEMENT_REACTIONS = new Map([
  ['burn', 'burning'],
  ['electromagnetic', 'conducting'],
  ['cold', 'frozen'],
  ['natural', 'corrosion'],
]);

/** 连击层数对应的伤害倍率加成表（战技 / 终结技）。 */
const LINK_BONUS_TABLE = {
  skill: [0, 0.30, 0.45, 0.60, 0.75],
  ult: [0, 0.20, 0.30, 0.40, 0.50],
};

/**
 * 敌方与队伍共享战斗效果模型（洁净室实现）。
 * 支持互斥四元素附着（同元素叠层触发爆发，异元素清空并触发反应）、物理破防与连击共享池。
 */
export class ElementCombatModel {
  constructor() {
    this.reset();
  }

  reset() {
    this.inflictionElement = null;
    this.inflictionStacks = 0;
    this.inflictionRemainingMs = 0;
    this.shredStacks = 0;
    this.linkStacks = 0;
    this.activeStatuses = new Map();
  }

  /** 施加元素附着并返回结算事件（null / 'spell_burst' / 异元素反应名）。 */
  applyInfliction(element, durationMs = 20_000) {
    if (!ELEMENT_REACTIONS.has(element)) throw new Error(`unsupported element: ${element}`);
    if (this.inflictionElement === null) {
      this.inflictionElement = element;
      this.inflictionStacks = 1;
      this.inflictionRemainingMs = durationMs;
      return null;
    }
    if (this.inflictionElement === element) {
      this.inflictionStacks = Math.min(4, this.inflictionStacks + 1);
      this.inflictionRemainingMs = durationMs;
      return 'spell_burst';
    }
    const reaction = ELEMENT_REACTIONS.get(element);
    this.inflictionElement = null;
    this.inflictionStacks = 0;
    this.inflictionRemainingMs = 0;
    this.activeStatuses.set(reaction, durationMs);
    return reaction;
  }

  addShred(stacks = 1) {
    this.shredStacks = Math.min(4, this.shredStacks + Math.max(0, stacks));
    return this.shredStacks;
  }

  consumeShred() {
    const consumed = this.shredStacks;
    this.shredStacks = 0;
    return consumed;
  }

  addLink(stacks = 1) {
    this.linkStacks = Math.min(4, this.linkStacks + Math.max(0, stacks));
    return this.linkStacks;
  }

  consumeLink() {
    const consumed = this.linkStacks;
    this.linkStacks = 0;
    return consumed;
  }

  linkBonus(isUlt = false) {
    const table = isUlt ? LINK_BONUS_TABLE.ult : LINK_BONUS_TABLE.skill;
    return table[Math.min(4, Math.max(0, this.linkStacks))];
  }

  tick(elapsedMs) {
    if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return;
    if (this.inflictionRemainingMs > 0) {
      this.inflictionRemainingMs = Math.max(0, this.inflictionRemainingMs - elapsedMs);
      if (this.inflictionRemainingMs === 0) {
        this.inflictionElement = null;
        this.inflictionStacks = 0;
      }
    }
    for (const [status, remaining] of this.activeStatuses.entries()) {
      const next = remaining - elapsedMs;
      if (next <= 0) this.activeStatuses.delete(status);
      else this.activeStatuses.set(status, next);
    }
  }
}

/** 创建默认队伍槽位状态。 */
const createSlotState = (index, role = 'MainDps') => ({
  index,
  role,
  alive: true,
  lastSwitchInAt: -1,
  lastSwitchOutAt: -1,
  lastPerformAt: -1,
  lastSkillAt: -1,
  lastUltAt: -1,
  ultReady: false,
  skillReady: true,
  skillCdSec: 0,
  buffExpiresAt: -1,
});

/**
 * 通用三态入/脱战与队伍状态追踪器。
 * 遵循“入战从严、脱战从宽、元素印记两帧消抖”原则，兼顾 PC 与云游戏延迟闪烁场景。
 */
export class CombatStateTracker {
  constructor(options = {}) {
    this.teamSize = Math.max(1, Number(options.teamSize ?? 4));
    this.enterStrictFrames = Math.max(1, Number(options.enterStrictFrames ?? 2));
    this.requireTargetEvidence = options.requireTargetEvidence === true;
    this.exitGraceMs = Math.max(200, Number(options.exitGraceMs ?? 1500));
    this.retargetSettleMs = Math.max(100, Number(options.retargetSettleMs ?? 200));
    this.switchCooldownMs = Math.max(200, Number(options.switchCooldownMs ?? 1000));
    this.roles = Array.isArray(options.roles) ? options.roles : [];
    this.elementModel = new ElementCombatModel();
    this.reset();
  }

  reset() {
    this.phase = 'OUT_OF_COMBAT';
    this.entered = false;
    this.enterStreak = 0;
    this.lastEvidenceAt = -1;
    this.lastTickAt = -1;
    this.forceCombatUntil = -1;
    this.currentSlot = 0;
    this.targetLocked = false;
    this.protocolHotStart = false;
    this.endReason = '';
    this.marks = {};
    this.pendingMarks = null;
    this.slots = Array.from({ length: this.teamSize }, (_, index) => createSlotState(index, this.roles[index] ?? 'MainDps'));
    this.elementModel.reset();
  }

  /** 在释放大招或主动开怪后强制维持战斗窗口，避免演出遮挡 HUD 造成误脱战。 */
  forceCombatWindow(untilMs) {
    this.forceCombatUntil = Math.max(this.forceCombatUntil, untilMs);
  }

  /** 元素印记两帧一致确认，抑制特效短暂遮挡引起的抖动。 */
  updateMarks(rawMarks) {
    if (!rawMarks || typeof rawMarks !== 'object') return;
    if (this.pendingMarks === null) {
      this.marks = { ...rawMarks };
      this.pendingMarks = { ...rawMarks };
      return;
    }
    for (const [key, value] of Object.entries(rawMarks)) {
      if (this.pendingMarks[key] === value) this.marks[key] = value;
    }
    this.pendingMarks = { ...rawMarks };
  }

  /** 更新当前站场角色槽位并同步记录切出/切入时间戳。 */
  setCurrentSlot(slotIndex, nowMs) {
    if (!Number.isInteger(slotIndex) || slotIndex < 0 || slotIndex >= this.slots.length) return;
    if (this.currentSlot === slotIndex && this.slots[slotIndex].lastSwitchInAt >= 0) return;
    const prev = this.slots[this.currentSlot];
    if (prev && this.currentSlot !== slotIndex) prev.lastSwitchOutAt = nowMs;
    this.currentSlot = slotIndex;
    this.slots[slotIndex].lastSwitchInAt = nowMs;
  }

  /** 依据当前帧感知结果推进三态战斗状态机。 */
  update(obs, clock) {
    const nowMs = clock.now();
    if (this.lastTickAt >= 0) this.elementModel.tick(nowMs - this.lastTickAt);
    this.lastTickAt = nowMs;

    if (Number.isInteger(obs.currentSlot)) this.setCurrentSlot(obs.currentSlot, nowMs);
    this.targetLocked = obs.targetLocked === true;
    if (obs.protocolHotStart === true) this.protocolHotStart = true;

    if (Array.isArray(obs.ultsReady)) {
      obs.ultsReady.forEach((ready, idx) => {
        if (this.slots[idx]) this.slots[idx].ultReady = Boolean(ready);
      });
    }
    if (Array.isArray(obs.aliveSlots)) {
      obs.aliveSlots.forEach((alive, idx) => {
        if (this.slots[idx]) this.slots[idx].alive = Boolean(alive);
      });
    }
    if (obs.marks) this.updateMarks(obs.marks);

    // 入战从严：要求有明确敌人/锁敌/战斗HUD证据；脱战从宽：保留宽限时间与强制窗口
    const strongEvidence = Boolean(obs.enemyPresent || obs.targetLocked || obs.bossPresent);
    // 终末地离开战斗后队伍 HUD 仍会显示，不能只靠头像或技力维持攻击。
    const hudEvidence = !this.requireTargetEvidence && (obs.hudVisible || obs.linkReady);
    const keepEvidence = Boolean(strongEvidence || hudEvidence || nowMs < this.forceCombatUntil);

    if (this.phase === 'OUT_OF_COMBAT') {
      if (strongEvidence || nowMs < this.forceCombatUntil) {
        this.enterStreak += 1;
        this.lastEvidenceAt = nowMs;
        if (this.enterStreak >= this.enterStrictFrames) {
          this.phase = 'IN_COMBAT';
          this.entered = true;
        }
      } else {
        this.enterStreak = 0;
      }
      return this.phase;
    }

    if (keepEvidence) {
      this.lastEvidenceAt = nowMs;
      this.phase = 'IN_COMBAT';
      return this.phase;
    }

    const lostForMs = this.lastEvidenceAt >= 0 ? nowMs - this.lastEvidenceAt : this.exitGraceMs;
    if (lostForMs < this.exitGraceMs) {
      this.phase = 'UNCERTAIN';
      return this.phase;
    }

    this.phase = 'OUT_OF_COMBAT';
    this.endReason = 'combat-evidence-lost';
    return this.phase;
  }

  /** 判断某槽位是否仍在切人冷却中。 */
  onSwitchCooldown(slotIndex, clock) {
    const slot = this.slots[slotIndex];
    if (!slot || slot.lastSwitchOutAt < 0) return false;
    return clock.elapsedSince(slot.lastSwitchOutAt) < this.switchCooldownMs;
  }
}
