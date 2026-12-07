import { describe, expect, it } from 'vitest';
import { verifyMovement } from '../../../src/computation/navigation/movement-verifier.js';
import { confirmEndfieldStep } from '../../../src/execution/endfield-map-patrol.js';
import { findPolygonPath } from '../../../src/computation/navigation/pathfinder.js';
import { NavMeshBuilder } from '../../../src/computation/navigation/navmesh-builder.js';

const timing = { startedAt: 200, releasedAt: 700, direction: { x: 1, z: 0 } };
const routeSamples = (positions) => [20, 150, 280, 470, 650, 810, 1010].map((observedAt, index) => ({
  observedAt, position: { x: positions[index], z: 0 },
}));

describe('应龙关短步位移核验', () => {
  it.each([
    ['progress', [0, 0.1, 1, 3, 4, 4, 4.1]],
    ['rollback', [0, 0.1, 1, 3, 4, 0, 0.2]],
    ['regressed', [0, 0, 2, 6, 8, 3, 3]],
    ['stalled', [0, 0.1, 0, 0.2, 0, 0, 0.2]],
    ['unknown', [0, 0, 1, 3, 4, 3, 0]],
  ])('将序列判为 %s', (status, positions) => {
    expect(verifyMovement(routeSamples(positions), timing).status).toBe(status);
  });

  it('拒绝缺少步中帧或复用时间戳的序列', () => {
    const samples = routeSamples([0, 0, 1, 3, 4, 0, 0]);
    expect(verifyMovement(samples.filter(({ observedAt }) => observedAt <= 150 || observedAt >= 810), timing).status)
      .toBe('unknown');
    samples[3].observedAt = samples[2].observedAt;
    expect(verifyMovement(samples, timing).status).toBe('unknown');
  });

  it('仅在大地图确认回到同一起步格后封锁有证据的方向', () => {
    const start = { x: 2, z: 2 };
    const target = { x: 6, z: 2 };
    const map = new NavMeshBuilder({ spaceModel: 'moba-25d', cellSize: 4 }).build({
      mapId: 'rollback-check',
      observations: [start, target].map((position) => ({ position, region: 'walkable' })),
    });
    const [from, to] = findPolygonPath(map, start, target).polygonIds;
    const movement = verifyMovement(routeSamples([0, 0, 1, 3, 4, 0, 0]), timing);
    const step = { from, to, next: to, vector: { x: 3, z: 0 } };
    const receipt = confirmEndfieldStep({ movement, start, end: start, step, afterPolygon: from });
    expect(receipt).toEqual({ status: 'rollback', blockedTransition: { from, to } });
    const options = { blockedTransitions: [receipt.blockedTransition] };
    expect(findPolygonPath(map, start, target, options).status).toBe('blocked');
    expect(findPolygonPath(map, target, start, options).status).toBe('complete');
    expect(confirmEndfieldStep({ movement, start, end: start, step: { ...step, to: from }, afterPolygon: from }).blockedTransition)
      .toBeUndefined();
    expect(confirmEndfieldStep({ movement, start, end: target, step, afterPolygon: to }).blockedTransition)
      .toBeUndefined();
  });

  it('接受已规划相邻格的实测落脚，拒绝越路网和定位不一致', () => {
    const movement = { status: 'progress' };
    const start = { x: 1, z: 1 };
    const step = { from: 'a', to: 'a', next: 'b', vector: { x: 2, z: 0 } };
    const end = { x: 4.1, z: 1 };
    expect(confirmEndfieldStep({ movement, start, end, step, afterPolygon: 'b' }).status).toBe('progress');
    expect(confirmEndfieldStep({ movement, start, end, step, afterPolygon: 'c' }).reason).toBe('outside-planned-corridor');
    expect(confirmEndfieldStep({ movement, start, end: start, step, afterPolygon: 'a' }).reason).toBe('map-position-disagrees-with-step');
  });
});
