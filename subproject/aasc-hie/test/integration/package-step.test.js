import { describe, expect, it, vi } from 'vitest';
import { NavigationRuntime } from '../../src/runtime/navigation-runtime.js';
import { CommandExecutor } from '../../src/execution/navigator-executor.js';

const navigationPackage = {
  goals: [{ id: 'open-daily', flowId: 'daily-flow' }],
  states: [{ id: 'guide', matches: [{ assetId: 'daily-button', gotoFlow: 'daily-flow', threshold: 0.94 }] }],
  flows: [{ id: 'daily-flow', navigator: 'ui', start: 'tap', steps: [
    { id: 'tap', kind: 'action', stateId: 'guide', assetId: 'daily-button', goto: 'handoff', nextStateId: 'daily' },
    { id: 'handoff', kind: 'handoff', action: { action: 'manual' } },
  ] }],
};

const observation = (time, page = 'guide') => ({
  observedAt: time, topmost: page, ui: [{ id: page, confidence: 0.99 }], confidence: 0.99, unknowns: [],
  buttons: page === 'guide' ? [{ id: 'daily-button', gotoFlow: 'daily-flow', confidence: 0.99,
    bounds: { x: 100, y: 200, width: 21, height: 11 } }] : [],
});

const setup = (frames, options = {}) => {
  let now = 1000;
  const tap = vi.fn(async () => {});
  const executor = options.executor ?? new CommandExecutor({ enabled: true, now: () => now, adb: { tap } });
  const runtime = new NavigationRuntime({
    monotonicNow: () => now, execution: { enabled: true }, commandExecutor: executor,
    frameSource: { next: async () => { now += 10; return frames.shift(); } },
    recognizer: { observe: async (frame) => frame },
  });
  return { runtime, tap };
};

describe('navigation package single step', () => {
  it('clicks the observed button once and verifies a later expected page', async () => {
    const { runtime, tap } = setup([observation(1010), observation(1020, 'daily')]);
    const result = await runtime.executePackageGoal(navigationPackage, 'open-daily');
    expect(result).toMatchObject({ executed: true, verified: true, reason: 'verified' });
    expect(tap).toHaveBeenCalledExactlyOnceWith(110, 205);
  });

  it('does not click when the source page is ambiguous or button is absent', async () => {
    for (const frame of [
      { ...observation(1010), topmost: null, ui: [], unknowns: ['ambiguous-page'] },
      { ...observation(1010), buttons: [] },
    ]) {
      const { runtime, tap } = setup([frame]);
      expect((await runtime.executePackageGoal(navigationPackage, 'open-daily')).executed).toBe(false);
      expect(tap).not.toHaveBeenCalled();
    }
  });

  it('never retries after an unexpected or old verification frame', async () => {
    for (const after of [observation(1020, 'other'), observation(1010, 'daily')]) {
      const { runtime, tap } = setup([observation(1010), after]);
      const result = await runtime.executePackageGoal(navigationPackage, 'open-daily');
      expect(result).toMatchObject({ executed: true, verified: false });
      expect(tap).toHaveBeenCalledOnce();
    }
  });

  it('rejects stale input and reports uncertain executor failures without retrying', async () => {
    const stale = setup([observation(-5000)]);
    expect(await stale.runtime.executePackageGoal(navigationPackage, 'open-daily')).toMatchObject({ executed: false, message: 'stale-frame' });
    expect(stale.tap).not.toHaveBeenCalled();
    const execute = vi.fn(async () => { throw new Error('device disconnected'); });
    const failed = setup([observation(1010)], { executor: { execute } });
    expect(await failed.runtime.executePackageGoal(navigationPackage, 'open-daily')).toMatchObject({ executed: null, reason: 'execution-unknown' });
    expect(execute).toHaveBeenCalledOnce();
  });

  it('blocks flows without the explicit manual handoff', async () => {
    const unsafePackage = structuredClone(navigationPackage);
    unsafePackage.flows[0].steps[1].action.action = 'tap';
    const { runtime, tap } = setup([observation(1010)]);
    expect(await runtime.executePackageGoal(unsafePackage, 'open-daily')).toMatchObject({ executed: false, reason: 'unsupported-package-flow' });
    expect(tap).not.toHaveBeenCalled();
  });

  it('stops with a manual handoff when no expected next page was declared', async () => {
    const noNext = structuredClone(navigationPackage);
    delete noNext.flows[0].steps[0].nextStateId;
    const { runtime, tap } = setup([observation(1010), observation(1020, 'other')]);
    expect(await runtime.executePackageGoal(noNext, 'open-daily')).toMatchObject({ executed: true, verified: false, reason: 'manual-handoff' });
    expect(tap).toHaveBeenCalledOnce();
  });
});
