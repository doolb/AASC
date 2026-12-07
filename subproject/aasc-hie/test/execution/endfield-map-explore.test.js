import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { NavMeshBuilder } from '../../src/computation/navigation/navmesh-builder.js';
import { NavMeshStore } from '../../src/computation/navigation/navmesh-store.js';
import { buildPolygonGraph, findPolygonPath } from '../../src/computation/navigation/pathfinder.js';
import { chooseEndfieldFrontier, exploreEndfieldFrontier } from '../../src/execution/endfield-map-explore.js';

const mapId = 'frontier-test';
const start = { x: 538.28, z: 352.61 };
const landing = { x: 538.28, z: 351.68 };
const before = 'poly:134:88';
const discovered = 'poly:134:87';
const unverifiedSide = 'poly:133:87';
const builder = new NavMeshBuilder({ spaceModel: 'moba-25d', cellSize: 4 });
const seed = {
  mapId,
  observations: [
    start, { x: 534, z: 354 }, { x: 534, z: 350 },
  ].map((position) => ({ position, region: 'walkable' })),
};

const map = builder.build(seed);
const newResult = (position = start) => ({
  mapId, revision: map.revision, status: 'blocked', start: position, position, steps: [], blockedTransitions: [],
});

const moveThrough = (result, pickEnd) => vi.fn(async (step, lookup, target) => {
  const outcome = pickEnd(target, result.position, step);
  const end = outcome.end;
  const receipt = { ...step, target, start: result.position, end, endPolygon: lookup(end), verification: outcome.verification, mapConfidence: 0.98 };
  result.position = end;
  result.steps.push(receipt);
  return receipt;
});

describe('应龙关未测相邻格', () => {
  it('选择可一步试探的方向，并避开本轮和历史已经封锁的方向', () => {
    const first = chooseEndfieldFrontier({ map, position: start, size: 4 });
    expect(first).toMatchObject({ from: before, to: discovered, step: { to: discovered } });
    const blockedTransitions = [{ from: before, to: discovered }];
    const alternative = chooseEndfieldFrontier({ map: { ...map, blockedTransitions }, position: start, size: 4 });
    expect(alternative).toBeDefined();
    expect(alternative.to).not.toBe(discovered);
  });

  it('从贴近边线的临时落脚点回到原网格内侧后才确认新格', async () => {
    const result = newResult();
    const move = moveThrough(result, (target) => ({
      end: target === 'frontier-probe' ? landing : { x: 538.5, z: 353.22 },
      verification: { status: 'progress' },
    }));
    const finished = await exploreEndfieldFrontier({ map, result, move });
    expect(move.mock.calls.map(([, , target]) => target)).toEqual(['frontier-probe', 'frontier-return']);
    expect(finished).toMatchObject({ status: 'complete', returnedToStart: true, newCells: [{ id: discovered, from: before, position: landing }] });
  });

  it('发现回退后改选方向，回撤失去证据时保留临时记录', async () => {
    const result = newResult();
    const move = moveThrough(result, (target, position, step) => {
      if (step.to === discovered) {
        return { end: position, verification: { status: 'rollback', blockedTransition: { from: before, to: discovered } } };
      }
      if (target === 'frontier-return') {
        return { end: position, verification: { status: 'unknown', reason: 'incomplete-motion-track' } };
      }
      return { end: { x: position.x + step.vector.x, z: position.z + step.vector.z }, verification: { status: 'progress' } };
    });
    const finished = await exploreEndfieldFrontier({ map, result, move });
    expect(finished).toMatchObject({
      status: 'blocked', reason: 'frontier-retreat-unconfirmed', retreatReason: 'incomplete-motion-track',
      newCells: [], blockedTransitions: [{ from: before, to: discovered }],
    });
    expect(finished.probes.map(({ status }) => status)).toEqual(['rollback', 'provisional']);
  });

  it('续跑时核对落脚及版本，符合才恢复回撤', async () => {
    const report = {
      ...newResult(), probes: [{ from: before, to: discovered, status: 'provisional', landing }],
      steps: [{
        from: before, to: discovered, target: 'frontier-probe', start, end: landing, endPolygon: discovered,
        verification: { status: 'progress' }, mapConfidence: 0.98,
      }],
    };
    const result = newResult(landing);
    const move = moveThrough(result, () => ({ end: { x: 538.5, z: 353.22 }, verification: { status: 'progress' } }));
    const rejected = await exploreEndfieldFrontier({ map, result, move, resume: { ...report, revision: map.revision - 1 } });
    expect(rejected.reason).toBe('frontier-resume-position-disagrees');
    expect(move).not.toHaveBeenCalled();
    const accepted = await exploreEndfieldFrontier({ map, result, move, resume: report });
    expect(accepted.status).toBe('complete');
    expect(move.mock.calls.map(([, , target]) => target)).toEqual(['frontier-return']);
  });

  it('保留原邻接，新格只接入实测边，基础数据重建时保留已核验勘测', async () => {
    const rootDir = await mkdtemp(join(tmpdir(), 'aasc-grid-extension-'));
    try {
      const store = new NavMeshStore({ rootDir });
      const sourceSessions = [{
        id: 'frontier-sample',
        verifiedGridExtension: {
          observations: [{ position: landing, region: 'walkable' }],
          transitions: [{ from: before, to: discovered }, { from: discovered, to: before }],
        },
      }];
      await builder.buildAndStore(store, mapId, { ...seed, sourceSessions });
      const rebuilt = await builder.buildAndStore(store, mapId, seed);
      const graph = buildPolygonGraph(rebuilt);
      expect(graph[discovered]).toEqual([before]);
      expect(graph[unverifiedSide]).not.toContain(discovered);
      expect(graph[before]).toContain('poly:133:88');
      expect(findPolygonPath(rebuilt, start, landing).polygonIds).toEqual([before, discovered]);
      expect(findPolygonPath(rebuilt, landing, start).polygonIds).toEqual([discovered, before]);
      await expect(store.replaceDocument(mapId, rebuilt, rebuilt.revision - 1)).rejects.toMatchObject({ code: 'NAVMESH_REVISION_CONFLICT' });
      const writers = [store, new NavMeshStore({ rootDir })];
      const concurrent = await Promise.allSettled(writers.map((writer, index) => writer.replaceDocument(
        mapId, { ...rebuilt, observationBatch: index }, rebuilt.revision,
      )));
      expect(concurrent.map((entry) => entry.status).sort()).toEqual(['fulfilled', 'rejected']);
      expect(['NAVMESH_REVISION_CONFLICT', 'NAVMESH_WRITE_IN_PROGRESS']).toContain(concurrent.find((entry) => entry.status === 'rejected').reason.code);
      expect((await store.load(mapId)).revision).toBe(rebuilt.revision + 1);
    } finally {
      await rm(rootDir, { recursive: true, force: true });
    }
  });
});
