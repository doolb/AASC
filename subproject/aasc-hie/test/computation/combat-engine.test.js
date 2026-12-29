import { describe, expect, it } from 'vitest';
import { FreezeAwareClock } from '../../src/computation/combat/freeze-clock.js';
import { CombatStateTracker, ElementCombatModel } from '../../src/computation/combat/combat-state.js';
import { RotationDslEngine } from '../../src/computation/combat/rotation-dsl.js';
import { PrioritySwitchPlanner } from '../../src/computation/combat/switch-planner.js';
import { CombatStrategyRegistry } from '../../src/computation/combat/strategy-registry.js';

describe('AASC 原生战斗计算核心', () => {
  it('FreezeAwareClock 精确扣除大招与冻结动画时长', () => {
    let now = 10_000;
    const clock = new FreezeAwareClock({ now: () => now });
    const skillStart = now;
    now += 1000;
    clock.recordFreeze(now, 1500, { minDurationMs: 100 });
    now += 2500; // 总经过 3500ms，扣除 (1500 - 100) = 1400ms => 有效 2100ms
    expect(clock.elapsedSince(skillStart)).toBe(2100);
  });

  it('ElementCombatModel 正确处理四元素附着叠加、异元素反应与连击加成', () => {
    const model = new ElementCombatModel();
    expect(model.applyInfliction('cold')).toBeNull();
    expect(model.applyInfliction('cold')).toBe('spell_burst');
    expect(model.inflictionStacks).toBe(2);
    expect(model.applyInfliction('burn')).toBe('burning');
    expect(model.inflictionElement).toBeNull();
    expect(model.inflictionStacks).toBe(0);
    model.addLink(3);
    expect(model.linkBonus(false)).toBe(0.60);
    expect(model.linkBonus(true)).toBe(0.40);
    expect(model.consumeLink()).toBe(3);
  });

  it('CombatStateTracker 严格两帧入战、宽限脱战与元素印记两帧消抖', () => {
    let now = 1000;
    const clock = new FreezeAwareClock({ now: () => now });
    const tracker = new CombatStateTracker({ enterStrictFrames: 2, exitGraceMs: 1500 });

    expect(tracker.update({ enemyPresent: true, marks: { fire: 1 } }, clock)).toBe('OUT_OF_COMBAT');
    now += 100;
    expect(tracker.update({ enemyPresent: true, marks: { fire: 2 } }, clock)).toBe('IN_COMBAT');
    expect(tracker.marks.fire).toBe(1); // 变化仅 1 帧，暂未确认
    now += 100;
    expect(tracker.update({ enemyPresent: true, marks: { fire: 2 } }, clock)).toBe('IN_COMBAT');
    expect(tracker.marks.fire).toBe(2); // 连续两帧一致后确认

    now += 500;
    expect(tracker.update({ enemyPresent: false, hudVisible: false }, clock)).toBe('UNCERTAIN');
    now += 1600;
    expect(tracker.update({ enemyPresent: false, hudVisible: false }, clock)).toBe('OUT_OF_COMBAT');
  });

  it('RotationDslEngine 按终末地优先级排轴并跳过阵亡槽位', () => {
    let now = 5000;
    const clock = new FreezeAwareClock({ now: () => now });
    const state = new CombatStateTracker({ teamSize: 4 });
    state.setCurrentSlot(1, now);
    state.slots[2].alive = false;

    const dsl = new RotationDslEngine({
      skillSequence: [0, 1, 2, 3],
      rules: [
        { id: 'link', when: 'linkReady == true', action: 'combat.link' },
        { id: 'ult', when: 'anyUltReady == true', action: 'combat.ult_ready_any' },
        { id: 'skill', when: 'skillBar >= 1.0', action: 'combat.cycle_skill' },
        { id: 'normal', when: 'always', action: { type: 'combat.normal_attack', count: 1 } },
      ],
    });

    expect(dsl.decide({ linkReady: true, skillBar: 2.0 }, state, clock)).toMatchObject({ type: 'combat.link' });
    expect(dsl.decide({ linkReady: false, ultsReady: [false, false, false, true], skillBar: 2.0 }, state, clock))
      .toMatchObject({ type: 'combat.ult', slot: 3 });
    // 对齐当前主控槽位 1，下一次跳过阵亡槽位 2 直达 3
    expect(dsl.decide({ linkReady: false, ultsReady: [], skillBar: 1.5 }, state, clock))
      .toMatchObject({ type: 'combat.skill', slot: 1 });
    expect(dsl.decide({ linkReady: false, ultsReady: [], skillBar: 1.5 }, state, clock))
      .toMatchObject({ type: 'combat.skill', slot: 3 });
  });

  it('PrioritySwitchPlanner 与 CombatStrategyRegistry 按定位与治疗紧急度决策切人', () => {
    let now = 20_000;
    const clock = new FreezeAwareClock({ now: () => now });
    const state = new CombatStateTracker({ teamSize: 3, roles: ['MainDps', 'SubDps', 'Healer'] });
    state.setCurrentSlot(0, now - 5000);
    state.slots[1].ultReady = true;

    const planner = new PrioritySwitchPlanner();
    expect(planner.pickSwitchTarget({ selfHealthRatio: 0.9 }, state, clock).slotIndex).toBe(1);
    expect(planner.pickSwitchTarget({ selfHealthRatio: 0.25 }, state, clock).slotIndex).toBe(2);

    const registry = new CombatStrategyRegistry();
    expect(registry.list()).toEqual(expect.arrayContaining(['rotation-dsl', 'priority-switch', 'periodic-skill']));
  });
});
