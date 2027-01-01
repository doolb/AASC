import { createWuwaStrategy } from './wuwa-strategy.js';
import { RotationDslEngine } from './rotation-dsl.js';
import { PrioritySwitchPlanner } from './switch-planner.js';
import { CombatScriptStrategy } from './script-strategy.js';

/**
 * 战斗策略注册表（表驱动工厂，禁止大段 if-else）。
 * 内置 rotation-dsl（终末地等排轴型）、priority-switch（蓝色星原/异环等切人轮换型）与 periodic-skill（二重螺旋等挂机型）。
 */
export class CombatStrategyRegistry {
  constructor() {
    this.factories = new Map();
    this.registerDefaults();
  }

  register(id, factory) {
    if (typeof id !== 'string' || !id.trim()) throw new Error('strategy id is required');
    if (typeof factory !== 'function') throw new Error('strategy factory must be a function');
    this.factories.set(id.trim(), factory);
    return this;
  }

  create(id, config = {}) {
    const factory = this.factories.get(id);
    if (!factory) throw new Error(`unknown combat strategy: ${id}`);
    return factory(config);
  }

  list() {
    return [...this.factories.keys()];
  }

  // 脚本仅由单场请求创建，不改变常规策略表。只有终末地的临时普通模式需要原策略。
  createScript(program, profile) {
    const normal = program.format === 'ok-end-field'
      ? this.create(profile.strategy, profile.strategyConfig) : undefined;
    return new CombatScriptStrategy(program, normal);
  }

  registerDefaults() {
    this.register('wuwa', createWuwaStrategy);
    // 1. 声明式条件排轴策略（终末地默认）
    this.register('rotation-dsl', (config = {}) => {
      const engine = new RotationDslEngine({
        rules: config.rotationRules ?? [],
        skillSequence: config.skillSequence ?? [0, 1, 2, 3],
      });
      return {
        id: 'rotation-dsl',
        reset: () => engine.reset(),
        decide: (obs, state, clock) => engine.decide(obs, state, clock),
      };
    });

    // 2. 优先级切人轮换策略（蓝色星原 / 异环等小队轮换）
    this.register('priority-switch', (config = {}) => {
      const planner = new PrioritySwitchPlanner(config.switchPlanner ?? {});
      const dsl = new RotationDslEngine({ rules: config.onFieldRules ?? [] });
      return {
        id: 'priority-switch',
        reset: () => dsl.reset(),
        decide: (obs, state, clock) => {
          const current = state.slots[state.currentSlot];
          if (current?.ultReady) return { type: 'combat.ult', slot: state.currentSlot, ruleId: 'current-ult' };
          const switchPick = planner.pickSwitchTarget(obs, state, clock);
          if (switchPick && config.preferSwitchWhenHigher !== false && switchPick.score >= Number(config.switchThreshold ?? 320)) {
            return { type: 'combat.switch_char', slot: switchPick.slotIndex, ruleId: 'priority-switch', score: switchPick.score };
          }
          return dsl.decide(obs, state, clock);
        },
      };
    });

    // 3. 定时单键挂机策略（二重螺旋等刷委托场景）
    this.register('periodic-skill', (config = {}) => {
      const actionType = config.primaryAction ?? 'combat.skill';
      const fallbackType = config.fallbackAction ?? 'combat.normal_attack';
      const intervalMs = Math.max(100, Number(config.intervalMs ?? 500));
      let lastPrimaryAt = -1;
      return {
        id: 'periodic-skill',
        reset: () => { lastPrimaryAt = -1; },
        decide: (_obs, state, clock) => {
          if (lastPrimaryAt < 0 || clock.elapsedSince(lastPrimaryAt) >= intervalMs) {
            lastPrimaryAt = clock.now();
            return { type: actionType, slot: state.currentSlot, ruleId: 'periodic-primary' };
          }
          return { type: fallbackType, count: 1, ruleId: 'periodic-fallback' };
        },
      };
    });
  }
}
