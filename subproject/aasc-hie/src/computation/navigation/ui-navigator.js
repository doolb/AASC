import { Navigator } from './map-navigator.js';
import { buildNavigationChain } from './navigation-chain.js';

const clone = (value) => {
  if (Array.isArray(value)) return value.map(clone);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clone(item)]));
  return value;
};

/** Compute UI actions from already-normalized UI state; image recognition stays outside computation. */
export class UiNavigator extends Navigator {
  constructor(options = {}) { super(options.id ?? 'ui', 'ui'); this.actionGenerator = options.actionGenerator; }

  getCurrentState(worldState = {}) {
    const layers = worldState.ui?.layers ?? [];
    return { navigatorId: this.id, mode: this.mode, id: worldState.ui?.topmost ?? layers.at(-1)?.id, status: layers.length ? 'confirmed' : 'unknown', confidence: Number(worldState.ui?.confidence ?? worldState.confidence ?? 0), stateVersion: worldState.stateVersion, observedAt: worldState.observedAt, data: { layers: clone(layers), topmost: worldState.ui?.topmost ?? null } };
  }

  plan(worldState = {}, goal = {}) {
    const state = this.getCurrentState(worldState);
    if (state.status !== 'confirmed') return { status: 'blocked', reason: 'ui-state-not-confirmed', navigatorId: this.id, goalId: goal.id, state };
    const action = goal.action ?? goal.command ?? goal.instruction ?? goal.target;
    if (!action || typeof action !== 'object') return { status: 'blocked', reason: 'ui-action-not-configured', navigatorId: this.id, goalId: goal.id, state };
    return { status: 'complete', navigatorId: this.id, goalId: goal.id, state, action: clone(action), confidence: state.confidence, stateVersion: worldState.stateVersion };
  }

  /** 只转换经过页面及按钮共同确认的单步入口，复杂流程交由调用方处理。 */
  planPackageStep(worldState, observation, navigationPackage, goalId) {
    const blocked = (reason) => ({ status: 'blocked', reason, navigatorId: this.id, goalId });
    const goal = navigationPackage?.goals?.find((item) => item.id === goalId);
    const flows = navigationPackage?.flows?.filter((item) => item.id === goal?.flowId) ?? [];
    if (!goal?.flowId || flows.length !== 1) return blocked('package-flow-not-found');
    const flow = flows[0];
    const steps = flow.steps ?? [];
    const step = steps.find((item) => item.id === flow.start);
    const handoff = steps.find((item) => item.id === step?.goto);
    if (flow.navigator !== 'ui' || step?.kind !== 'action' || !step.stateId || !step.assetId
      || handoff?.kind !== 'handoff' || handoff.action?.action !== 'manual') return blocked('unsupported-package-flow');
    const state = this.getCurrentState(worldState);
    if (state.status !== 'confirmed' || state.id !== step.stateId || observation?.topmost !== step.stateId
      || observation?.ui?.length !== 1 || observation.ui[0].id !== step.stateId
      || observation.unknowns?.length) return blocked('ui-state-not-confirmed');
    const declaredState = navigationPackage.states?.find((item) => item.id === step.stateId);
    const declarations = declaredState?.matches?.filter((item) => item.assetId === step.assetId && item.gotoFlow === flow.id) ?? [];
    if (declarations.length !== 1) return blocked('button-not-declared');
    const declaration = declarations[0];
    const buttons = observation.buttons?.filter((item) => item.id === (declaration.matchId ?? declaration.assetId)
      && item.gotoFlow === flow.id) ?? [];
    if (buttons.length !== 1) return blocked('button-not-confirmed');
    const button = buttons[0];
    const rect = button.bounds;
    const offset = step.clickPoint ?? { x: 0.5, y: 0.5 };
    const values = [rect?.x, rect?.y, rect?.width, rect?.height, offset.x, offset.y, button.confidence];
    if (!values.every(Number.isFinite) || rect.x < 0 || rect.y < 0 || rect.width <= 0 || rect.height <= 0
      || offset.x < 0 || offset.x > 1 || offset.y < 0 || offset.y > 1
      || button.confidence < Math.max(step.threshold ?? 0.8, declaration.threshold ?? 0.8)) return blocked('invalid-button');
    const action = { action: 'tap', mode: 'ui', point: { x: Math.round(rect.x + (rect.width - 1) * offset.x), y: Math.round(rect.y + (rect.height - 1) * offset.y) },
      confidence: Math.min(state.confidence, button.confidence), targetStateVersion: worldState.stateVersion,
      ...(step.nextStateId ? { nextStateId: step.nextStateId } : {}) };
    return { status: 'complete', navigatorId: this.id, goalId, state, action, stateVersion: worldState.stateVersion };
  }

  generateInstruction(worldState = {}, plan = {}) {
    if (!plan.action && plan.id) plan = this.plan(worldState, plan);
    if (plan.status !== 'complete') return { mode: 'none', confidence: Number(worldState.confidence ?? 0), reason: plan.reason ?? 'plan-not-complete', stateVersion: worldState.stateVersion };
    const action = this.actionGenerator ? this.actionGenerator(worldState, clone(plan.action), plan) : clone(plan.action);
    return { ...action, mode: action.mode ?? 'ui', sourceNavigator: this.id, targetStateVersion: worldState.stateVersion, confidence: plan.confidence ?? Number(worldState.confidence ?? 0) };
  }

  getNavigationChain(worldState, goal) { return buildNavigationChain(worldState, goal, { navigator: this, plan: this.plan(worldState, goal) }); }
}
