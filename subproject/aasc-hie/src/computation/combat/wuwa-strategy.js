import { PrioritySwitchPlanner } from './switch-planner.js';

// 驻场时长随队伍定位变化。每个槽位独立记时，切人是否成功始终由下一帧的队伍键位决定。
export function createWuwaStrategy(config) {
  const planner = new PrioritySwitchPlanner(config.switchPlanner);
  const next = new Map();
  return {
    id: 'wuwa',
    reset: () => next.clear(),
    decide(obs, state, clock) {
      const slot = state.currentSlot;
      const current = state.slots[slot];
      const now = clock.now();
      const available = key => now >= (next.get(key) ?? 0);
      const skills = [
        ['ult', current.ultReady, 'combat.ult'],
        ['echo', obs.linkReady, 'combat.link'],
        ['skill', obs.recommendReady, 'combat.skill'],
      ];
      for (const [name, ready, type] of skills) {
        if (!ready || !available(slot + name)) continue;
        next.set(slot + name, now + config.cooldowns[name]);
        return { type, slot, ruleId: 'wuwa-' + name };
      }
      if (available('switch') && clock.elapsedSince(current.lastSwitchInAt) >= config.fieldMs[slot]) {
        const pick = planner.pickSwitchTarget(obs, state, clock);
        if (pick) {
          next.set('switch', now + 1500);
          return { type: 'combat.switch_char', slot: pick.slotIndex, ruleId: 'wuwa-rotate' };
        }
      }
      return { type: 'combat.normal_attack', count: 1, ruleId: 'wuwa-fill' };
    },
  };
}
