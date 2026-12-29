import { evaluateExpression } from '../restricted-expression.js';

/** 内置语义动作解析表（避免大段 if-else）。 */
const ACTION_RESOLVERS = new Map([
  ['combat.link', () => ({ type: 'combat.link' })],
  ['combat.recommend', () => ({ type: 'combat.recommend' })],
  ['combat.approach', (_rule, _obs, _state, extra) => ({ type: 'combat.approach', durationMs: extra.durationMs ?? 400 })],
  ['combat.dodge', () => ({ type: 'combat.dodge' })],
  ['combat.lock_target', () => ({ type: 'combat.lock_target' })],
  ['combat.normal_attack', (_rule, _obs, _state, extra) => ({ type: 'combat.normal_attack', count: extra.count ?? 1 })],
  ['combat.ult_ready_any', (_rule, obs, state) => {
    const readyIndex = (obs.ultsReady ?? []).findIndex((ready, idx) => ready && state.slots[idx]?.alive !== false);
    if (readyIndex < 0) return null;
    return { type: 'combat.ult', slot: readyIndex };
  }],
  ['combat.cycle_skill', (_rule, _obs, state, extra, engine) => {
    const slot = engine.nextCycleSlot(state, extra.sequence);
    if (slot === null) return null;
    return { type: 'combat.skill', slot };
  }],
]);

/** 构建受限表达式求值上下文，只暴露安全的纯数据字段。 */
const buildEvalContext = (obs, state, clock) => {
  const ults = Array.isArray(obs.ultsReady) ? obs.ultsReady : [];
  const anyUltReady = ults.some((ready, idx) => ready && state.slots[idx]?.alive !== false);
  return {
    skillBar: Number(obs.skillBar ?? 0),
    linkReady: obs.linkReady === true,
    recommendReady: obs.recommendReady === true,
    anyUltReady,
    ult0Ready: ults[0] === true && state.slots[0]?.alive !== false,
    ult1Ready: ults[1] === true && state.slots[1]?.alive !== false,
    ult2Ready: ults[2] === true && state.slots[2]?.alive !== false,
    ult3Ready: ults[3] === true && state.slots[3]?.alive !== false,
    tooFar: obs.tooFar === true,
    enemyPresent: obs.enemyPresent === true,
    targetLocked: obs.targetLocked === true,
    bossBroken: obs.bossBroken === true,
    protocolHotStart: state.protocolHotStart === true,
    currentSlot: state.currentSlot,
    elapsedMs: clock.elapsed(),
    inflictionStacks: state.elementModel.inflictionStacks,
    shredStacks: state.elementModel.shredStacks,
    linkStacks: state.elementModel.linkStacks,
  };
};

/**
 * 声明式战斗排轴 DSL 引擎（洁净室实现）。
 * 按配置规则顺序评估条件（复用 restricted-expression），并维护跳过阵亡槽位的技能轮转指针。
 */
export class RotationDslEngine {
  constructor(options = {}) {
    this.rules = Array.isArray(options.rules) ? options.rules : [];
    this.defaultCycle = Array.isArray(options.skillSequence) && options.skillSequence.length
      ? options.skillSequence
      : [0, 1, 2, 3];
    this.cycleIndex = 0;
    this.aligned = false;
    this.ruleLastFired = new Map();
  }

  reset() {
    this.cycleIndex = 0;
    this.aligned = false;
    this.ruleLastFired.clear();
  }

  /** 将循环轴起点对齐到当前站场主控角色，避免开局强切。 */
  alignToCurrentSlot(currentSlot, sequence = this.defaultCycle) {
    if (this.aligned || !Number.isInteger(currentSlot)) return;
    const pos = sequence.indexOf(currentSlot);
    if (pos >= 0) this.cycleIndex = pos;
    this.aligned = true;
  }

  /** 取下一个存活槽位，自动跳过已阵亡槽位。 */
  nextCycleSlot(state, customSequence) {
    const seq = Array.isArray(customSequence) && customSequence.length ? customSequence : this.defaultCycle;
    this.alignToCurrentSlot(state.currentSlot, seq);
    for (let offset = 0; offset < seq.length; offset += 1) {
      const idx = (this.cycleIndex + offset) % seq.length;
      const slot = seq[idx];
      if (state.slots[slot]?.alive !== false) {
        this.cycleIndex = (idx + 1) % seq.length;
        return slot;
      }
    }
    return null;
  }

  /** 评估规则表并返回本帧应执行的语义动作。 */
  decide(obs, state, clock, overrideRules) {
    const rules = Array.isArray(overrideRules) ? overrideRules : this.rules;
    const context = buildEvalContext(obs, state, clock);
    const nowMs = clock.now();

    for (const rule of rules) {
      const ruleId = rule.id ?? rule.action;
      if (rule.oncePerBattle && this.ruleLastFired.has(ruleId)) continue;
      if (Number.isFinite(rule.cooldownMs) && this.ruleLastFired.has(ruleId)) {
        if (clock.elapsedSince(this.ruleLastFired.get(ruleId)) < rule.cooldownMs) continue;
      }
      const matched = !rule.when || rule.when === 'always'
        ? true
        : Boolean(evaluateExpression(rule.when, context));
      if (!matched) continue;

      const resolved = this.resolveAction(rule, obs, state);
      if (!resolved) continue;
      this.ruleLastFired.set(ruleId, nowMs);
      return { ...resolved, ruleId };
    }
    return { type: 'combat.normal_attack', count: 1, ruleId: 'fallback-normal' };
  }

  resolveAction(rule, obs, state) {
    const actionName = typeof rule.action === 'string' ? rule.action : rule.action?.type;
    const extra = typeof rule.action === 'object' && rule.action ? rule.action : (rule.params ?? {});
    const resolver = ACTION_RESOLVERS.get(actionName);
    if (resolver) return resolver(rule, obs, state, extra, this);
    if (actionName) return { ...extra, type: actionName };
    return null;
  }
}
