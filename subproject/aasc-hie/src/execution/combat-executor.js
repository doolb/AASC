import { isReadOnly } from './input-guard.js';
/**
 * 战斗安全执行器：在语义动作下发层提供 dryRun 隔离、锁敌 settle 防振荡与异常安全释放保护。
 */
export class CombatExecutor {
  constructor(options = {}) {
    if (!options.mapper?.dispatch) throw new Error('InputActionMapper is required');
    this.mapper = options.mapper;
    this.dryRun = options.dryRun !== false;
    this.retargetSettleMs = Math.max(100, Number(options.retargetSettleMs ?? 250));
    this.minActionIntervalMs = Math.max(0, Number(options.minActionIntervalMs ?? 30));
    this.now = options.now ?? (() => Date.now());
    this.lastActionAt = 0;
    this.lastLockAt = 0;
    this.history = [];
  }

  /** 执行单个语义动作；dryRun 时仅记录计划动作，不向设备发送任何输入。 */
  async execute(action) {
    const at = this.now();
    if (action.type === 'combat.lock_target' && this.lastLockAt > 0 && at - this.lastLockAt < this.retargetSettleMs) {
      return { executed: false, reason: 'lock-settle-cooldown', action };
    }
    if (this.lastActionAt > 0 && at - this.lastActionAt < this.minActionIntervalMs) {
      return { executed: false, reason: 'action-rate-limited', action };
    }

    const record = { at, action, dryRun: this.dryRun || isReadOnly() };
    this.history.push(record);
    if (this.history.length > 500) this.history.shift();

    if (record.dryRun) {
      this.lastActionAt = at;
      if (action.type === 'combat.lock_target') this.lastLockAt = at;
      return { executed: false, dryRun: true, reason: 'dry-run', action, completedAt: at };
    }

    await this.mapper.dispatch(action);
    const completedAt = this.now();
    this.lastActionAt = completedAt;
    if (action.type === 'combat.lock_target') this.lastLockAt = completedAt;
    return { executed: true, dryRun: false, reason: 'executed', action, completedAt };
  }

  /** 在战斗结束、超时或异常中断时强制释放所有已按住键鼠。 */
  async releaseAll() {
    if (this.dryRun || isReadOnly()) return;
    await this.mapper.releaseAll();
  }
}
