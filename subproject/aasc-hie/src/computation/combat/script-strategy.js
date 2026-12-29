/**
 * 单场指令调度器。decide 只读取本帧和时钟，绝不直接执行按键、阻塞等待或推进未发送的动作。
 * 由运行时在真实输入成功后调用 onExecuted，下一张新帧负责核对消耗、亮灯和主控槽位。
 */
const CONFIRM_MS = 5000;
const confirmations = new Map([
  ['combat.skill', (obs, pending) => Number.isFinite(obs.skillBar) && obs.skillBar <= pending.energy - 0.25],
  ['combat.link', (obs) => obs.linkReady === false],
  ['combat.ult', (obs, pending) => obs.ultsReady?.[pending.slot] === false],
  ['combat.switch_char', (obs, pending) => obs.currentSlot === pending.slot],
]);
const readiness = new Map([
  ['combat.skill', (obs) => obs.skillBar >= 1],
  ['combat.link', (obs) => obs.linkReady === true],
  ['combat.ult', (obs, slot) => obs.ultsReady?.[slot] === true],
  ['combat.switch_char', (obs) => Number.isInteger(obs.currentSlot)],
]);

export class CombatScriptStrategy {
  constructor(program, normal) {
    this.program = program;
    this.normal = normal;
    this.reset();
  }

  reset() {
    this.index = 0;
    this.startedAt = undefined;
    this.nextAt = 0;
    this.pending = null;
    this.waitingFor = undefined;
    this.stopReason = undefined;
    this.normalOnly = false;
    this.normal?.reset?.();
  }

  snapshot() {
    const { format, planId } = this.program;
    return {
      format, ...(planId ? { planId } : {}), step: this.index + 1,
      mode: this.normalOnly ? 'normal-fallback' : 'script',
      ...(this.waitingFor ? { waitingFor: this.waitingFor } : {}),
    };
  }

  // 明确的等待与效果核对优先于重新锁敌，防止停顿指令中途冒出额外的按键。
  get observing() {
    return Boolean(this.pending) || (!this.normalOnly && this.program.steps[this.index].type === 'wait');
  }

  advance() {
    this.index = (this.index + 1) % this.program.steps.length;
    this.startedAt = undefined;
    this.pending = null;
    this.waitingFor = undefined;
  }

  wait(reason) {
    this.waitingFor = reason;
    return null;
  }

  // 预览、限频、锁敌动作和临时普通模式的动作均不能使排轴前进。
  onExecuted(action, obs, completedAt) {
    if (action.scriptStep !== this.index + 1) return;
    const { intervalMs, steps } = this.program;
    if (intervalMs !== undefined) {
      this.nextAt = completedAt + intervalMs;
      return;
    }
    if (steps[this.index].repeatMs !== undefined) return;
    if (confirmations.has(action.type)) {
      this.pending = { type: action.type, slot: action.slot, energy: obs.skillBar, at: completedAt };
      this.waitingFor = 'action-confirmation';
      return;
    }
    this.advance();
  }

  decide(obs, state, clock) {
    const now = clock.now();
    const { intervalMs, steps, format } = this.program;
    this.waitingFor = undefined;
    if (this.normalOnly) return this.normal.decide(obs, state, clock);
    if (intervalMs !== undefined) {
      // 二重螺旋的单键间隔内不夹带普通攻击，也不使用其它游戏的就绪条件。
      if (now < this.nextAt) return this.wait('periodic-interval');
      return { ...steps[0], slot: 0, scriptStep: 1, ruleId: 'script-periodic' };
    }

    if (this.pending) {
      const confirmed = confirmations.get(this.pending.type)(obs, this.pending);
      if (!confirmed) {
        if (now - this.pending.at >= CONFIRM_MS) this.stopReason = 'combat-action-unconfirmed';
        return this.wait('action-confirmation');
      }
      this.advance();
    }

    // 跳过零等待和已经在场的角色。最多走一轮，避免空转或在同一帧发出多个动作。
    for (let offset = 0; offset < steps.length; offset += 1) {
      const step = steps[this.index];
      this.startedAt ??= now;
      const elapsed = now - this.startedAt;
      if (step.type === 'wait' || step.type === 'normal') {
        if (elapsed >= step.durationMs) {
          this.advance();
          continue;
        }
        return step.type === 'wait' ? this.wait('delay') : this.normal.decide(obs, state, clock);
      }
      if (step.repeatMs !== undefined && elapsed >= step.repeatMs) {
        this.advance();
        continue;
      }
      if (step.type === 'combat.switch_char' && obs.currentSlot === step.slot) {
        this.advance();
        continue;
      }

      // 手机终结技按钮对应当前角色，缺失主控证据时不能用状态机的默认零号位猜测。
      const slot = step.slot ?? obs.currentSlot;
      const ready = readiness.get(step.type);
      const unavailable = Number.isInteger(slot) && state.slots[slot]?.alive === false;
      if (unavailable || (ready && !ready(obs, slot))) {
        if (elapsed < CONFIRM_MS) return this.wait('action-ready');
        if (format === 'ok-end-field') {
          // 仅在尚未发送技能时回退普通战斗。已发出但效果不明的情况在上方单独停止。
          this.normalOnly = true;
          return this.normal.decide(obs, state, clock);
        }
        this.stopReason = 'combat-action-not-ready';
        return this.wait('action-ready');
      }

      const action = { type: step.type, scriptStep: this.index + 1, ruleId: 'script-sequence' };
      if (Number.isInteger(slot) && ['combat.ult', 'combat.skill', 'combat.switch_char'].includes(step.type)) {
        action.slot = slot;
      }
      if (step.durationMs !== undefined) action.durationMs = step.durationMs;
      return action;
    }
    return this.wait('next-frame');
  }
}
