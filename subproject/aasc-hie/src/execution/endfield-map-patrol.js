import { setTimeout as sleep } from 'node:timers/promises';
import { Localizer } from '../computation/navigation/localizer.js';
import { MapNavigator } from '../computation/navigation/map-navigator.js';
import { buildPolygonGraph, containsPoint } from '../computation/navigation/pathfinder.js';
import { verifyMovement } from '../computation/navigation/movement-verifier.js';
import { EndfieldMinimapLocalizer } from '../recognition/endfield-minimap-localizer.js';

// 当前固定视角下，每秒键盘输入在标定大地图坐标中的估计位移。
const cardinal = [
  { keys: [87], x: -4.4, z: 2.8 }, { keys: [68], x: -1.42, z: -4.36 },
  { keys: [83], x: 4.4, z: -2.8 }, { keys: [65], x: 1.42, z: 4.36 },
];
const movements = [...cardinal, ...cardinal.map((item, index) => {
  const next = cardinal[(index + 1) % cardinal.length];
  return { keys: [...item.keys, ...next.keys], x: (item.x + next.x) / Math.SQRT2, z: (item.z + next.z) / Math.SQRT2 };
})];
const subtract = (left, right) => ({ x: left.x - right.x, z: left.z - right.z });
const length = ({ x, z }) => Math.hypot(x, z);
const dot = (left, right) => left.x * right.x + left.z * right.z;
const axes = ['x', 'z'];
const minimumMotion = 1.4;

export const polygonLookup = (map) => {
  const polygons = map.tiles.flatMap((tile) => tile.polygons
    .filter((polygon) => polygon.walkable !== false && !polygon.blocked)
    .map((polygon) => ({
      ...polygon,
      vertices: polygon.vertices.map((vertex) => typeof vertex === 'object' ? vertex : tile.vertices[vertex]),
    })));
  return (point) => polygons.find((polygon) => containsPoint(polygon, point, axes))?.id;
};

export const selectEndfieldStep = (position, vector, path, lookup, graph, { mustCross = false } = {}) => {
  const from = path.polygonIds[0];
  const next = graph[from]?.includes(path.polygonIds[1]) ? path.polygonIds[1] : undefined;
  const candidates = [];
  for (const movement of movements) {
    const seconds = Math.max(0.4, Math.min(0.66, dot(vector, movement) / dot(movement, movement)));
    const candidate = { x: movement.x * seconds, z: movement.z * seconds };
    const distance = length(subtract(vector, candidate));
    if (length(vector) - distance < 0.13) continue;
    const corridor = [];
    for (let index = 1; index <= 8; index += 1) {
      corridor.push(lookup({ x: position.x + candidate.x * index / 8, z: position.z + candidate.z * index / 8 }));
    }
    if (!corridor.every((id) => id && (id === from || id === next))) continue;
    const to = corridor.at(-1);
    if (mustCross && to === from) continue;
    candidates.push({ keys: movement.keys, durationMs: Math.round(seconds * 1000), vector: candidate, from, to, next, distance });
  }
  candidates.sort((left, right) => left.distance - right.distance);
  return candidates[0];
};

const readMap = async (remote, tracker, tries) => {
  for (let attempt = 0; attempt < tries; attempt += 1) {
    const fix = tracker.mapFix(await remote.next());
    if (fix) return fix;
    if (attempt + 1 < tries) await sleep(130);
  }
  return undefined;
};

const observeStep = async (remote, tracker, step, observeFrame = () => {}) => {
  let first;
  let reference;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    first = await remote.next();
    reference = tracker.worldImage(first);
    if (reference) break;
    await sleep(160);
  }
  if (!reference) return { status: 'unknown', reason: 'gameplay-hud-unconfirmed' };
  try {
    observeFrame(first);
    const second = await remote.next();
    observeFrame(second);
    const samples = [
      { position: { x: 0, z: 0 }, confidence: 1, observedAt: first.observedAt },
      tracker.minimapPosition(reference, second),
    ].filter(Boolean);
    if (samples.length < 2 || length(samples[1].position) > minimumMotion / 2) {
      return { status: 'unknown', reason: 'minimap-baseline-unconfirmed' };
    }
    const timing = await remote.hold(step.keys, step.durationMs, async ({ until }) => {
      // 松键后再观察三帧。处于地图过渡或遮挡后的位姿一律不沿用。
      const deadline = until + 1300;
      let settled = 0;
      while (Date.now() < deadline && settled < 3) {
        const frame = await remote.next();
        observeFrame(frame);
        const sample = tracker.minimapPosition(reference, frame);
        if (!sample) continue;
        samples.push(sample);
        if (sample.observedAt >= until + 100) settled += 1;
      }
    });
    return {
      ...verifyMovement(samples, { ...timing, direction: step.vector, minProgress: minimumMotion, maxGapMs: 570 }),
      timing,
      samples,
    };
  } finally {
    reference.delete();
  }
};

export function confirmEndfieldStep({ movement, start, end, step, afterPolygon }) {
  if (movement.status === 'rollback') {
    if (length(subtract(end, start)) > 1.35) return { status: 'unknown', reason: 'map-position-disagrees-with-rollback' };
    const blockedTransition = afterPolygon === step.from && step.from !== step.to ? { from: step.from, to: step.to } : undefined;
    return { status: 'rollback', blockedTransition };
  }
  if (movement.status !== 'progress') return { status: movement.status, reason: movement.reason ?? 'movement-not-confirmed' };
  const displacement = subtract(end, start);
  if (!afterPolygon || (afterPolygon !== step.from && afterPolygon !== step.next)) {
    return { status: 'unknown', reason: 'outside-planned-corridor' };
  }
  // 方向和落脚格必须一致，位移上限留出加速与角色箭头质心的实机偏差。
  if (dot(displacement, step.vector) / length(step.vector) < 0.25 || length(displacement) > length(step.vector) + 1.65) {
    return { status: 'unknown', reason: 'map-position-disagrees-with-step' };
  }
  return { status: 'progress' };
}

const verifiedObservedCorridor = (map, start, end, blockedTransitions) => {
  const lookup = polygonLookup(map);
  const graph = buildPolygonGraph(map, { blockedTransitions });
  let prior = lookup(start);
  if (!prior) return false;
  for (let index = 1; index <= 24; index += 1) {
    const id = lookup({ x: start.x + (end.x - start.x) * index / 24, z: start.z + (end.z - start.z) * index / 24 });
    if (!id || (prior !== id && !graph[prior]?.includes(id))) return false;
    prior = id;
  }
  return true;
};

// 普通巡游与未测格试探共享一次地图会话。每次移动先核实 HUD，再读取独立的新落脚帧。
export async function withEndfieldMapSession({ remote, tracker, map, minimap = false, signal }, run) {
  const result = { status: 'blocked', mapId: map.mapId, revision: map.revision, steps: [], blockedTransitions: [] };
  const localizer = new Localizer();
  const minimapLocalizer = new EndfieldMinimapLocalizer(tracker);
  let anchorPending = true;
  result.localization = { minimapSteps: 0, mapChecks: 0, calibrationSamples: 0 };
  const initial = await remote.next();
  let fix = tracker.mapFix(initial);
  let mapOpen = Boolean(fix);
  let restoreWorld = false;
  if (!fix) {
    const world = tracker.worldImage(initial);
    if (!world) return { ...result, reason: 'endfield-scene-unconfirmed' };
    world.delete();
    restoreWorld = true;
  }
  await remote.activate();
  await sleep(250);
  const toggleMap = async () => {
    fix = undefined;
    await remote.tap(77, 130);
    mapOpen = !mapOpen;
    await sleep(900);
  };
  try {
    if (!fix) {
      await toggleMap();
      fix = await readMap(remote, tracker, 4);
    }
    if (!fix) return { ...result, reason: 'big-map-unconfirmed' };
    const startPose = localizer.update(fix, map);
    result.start = startPose.position;
    result.position = startPose.position;
    const move = async (step, lookup, target) => {
      if (signal?.aborted) throw new Error('endfield-training-stopped');
      const start = result.position;
      if (mapOpen) await toggleMap();
      let miniFix;
      let trackingLost = false;
      const movement = await observeStep(remote, tracker, step, (frame) => {
        if (!minimap) return;
        if (anchorPending) {
          anchorPending = !minimapLocalizer.anchor(frame, start);
          return;
        }
        const observation = minimapLocalizer.update(frame);
        if (observation) miniFix = observation;
        else if (minimapLocalizer.transform) trackingLost = true;
      });
      const receipt = { target, ...step, start, movement };
      result.steps.push(receipt);
      if (movement.reason === 'gameplay-hud-unconfirmed') {
        receipt.verification = movement;
        return receipt;
      }
      const estimatedPolygon = miniFix ? lookup(miniFix.position) : undefined;
      const estimatedOutside = !estimatedPolygon || (estimatedPolygon !== step.from && estimatedPolygon !== step.next);
      const checkpoint = !minimap || !minimapLocalizer.transform || trackingLost || !miniFix || estimatedOutside
        || movement.status !== 'progress' || target === 'frontier-probe' || target === 'frontier-return';
      let observation = miniFix;
      if (checkpoint) {
        await toggleMap();
        fix = await readMap(remote, tracker, 6);
        result.localization.mapChecks += 1;
        if (!fix) {
          receipt.verification = { status: 'unknown', reason: 'big-map-after-step-unconfirmed' };
          return receipt;
        }
        observation = localizer.update(fix, map);
        receipt.localizationMethod = 'map';
        if (miniFix) {
          receipt.minimapEstimate = miniFix.position;
          receipt.mapCorrectionDistance = length(subtract(observation.position, miniFix.position));
        }
        if (minimap && !minimapLocalizer.transform && !trackingLost && movement.status === 'progress') {
          minimapLocalizer.calibrate(movement, start, observation.position);
        }
        anchorPending = true;
      } else {
        result.localization.minimapSteps += 1;
        receipt.localizationMethod = 'minimap';
      }
      result.localization.calibrationSamples = minimapLocalizer.samples.length;
      result.localization.calibrated = Boolean(minimapLocalizer.transform);
      receipt.end = observation.position;
      receipt.mapConfidence = observation.confidence;
      receipt.endPolygon = lookup(receipt.end);
      result.position = receipt.end;
      receipt.verification = confirmEndfieldStep({ movement, start, end: receipt.end, step, afterPolygon: receipt.endPolygon });
      if (minimap && receipt.verification.reason === 'outside-planned-corridor'
        && verifiedObservedCorridor(map, start, receipt.end, result.blockedTransitions)) {
        receipt.verification = confirmEndfieldStep({
          movement, start, end: receipt.end, step: { ...step, next: receipt.endPolygon }, afterPolygon: receipt.endPolygon,
        });
      }
      return receipt;
    };
    return await run({ result, move });
  } finally {
    minimapLocalizer.close();
    // 从野外开始时只在最后一帧已确认大地图的情况下恢复野外界面。
    if (restoreWorld && mapOpen && fix) await remote.tap(77, 130);
  }
}

export async function followEndfieldTarget({ map, result, move, target, maxSteps, arrivalRadius = 2 }) {
  const lookup = polygonLookup(map);
  const navigator = new MapNavigator('endfield-map', 'map', { map, arrivalRadius });
  while (true) {
    const position = result.position;
    const world = { self: { position } };
    const pathOptions = { blockedTransitions: result.blockedTransitions };
    const currentPolygon = lookup(position);
    const requireCrossing = target.polygon && currentPolygon !== target.polygon;
    const plan = navigator.plan(world, { ...target, pathOptions, ...(requireCrossing ? { arrivalRadius: 0 } : {}) });
    if (plan.reached && currentPolygon) {
      return { status: 'reached', id: target.id, position, distance: length(subtract(target.target, position)) };
    }
    if (plan.status !== 'complete') return { status: 'blocked', reason: plan.reason };
    if (result.steps.length >= maxSteps) return { status: 'blocked', reason: 'step-budget-exhausted' };
    const instruction = navigator.generateInstruction(world, plan);
    if (instruction.action !== 'move') return { status: 'blocked', reason: 'safe-movement-instruction-unavailable' };
    const step = selectEndfieldStep(position, instruction.vector, plan.path, lookup, buildPolygonGraph(map, pathOptions));
    if (!step) return { status: 'blocked', reason: 'safe-short-step-unavailable' };
    const { verification } = await move(step, lookup, target.id);
    if (verification.blockedTransition) {
      result.blockedTransitions.push(verification.blockedTransition);
      continue;
    }
    if (verification.status !== 'progress') return { status: 'blocked', reason: verification.reason ?? verification.status };
  }
}

export async function runEndfieldMapPatrol({ remote, tracker, map, waypoints, maxSteps = 32 }) {
  const targets = waypoints.map((id) => {
    const landmark = map.landmarks.find((item) => item.id === id && item.type !== 'map-anchor');
    if (!landmark) throw new Error('unknown-endfield-waypoint:' + id);
    return { id, target: landmark.position };
  });
  return await withEndfieldMapSession({ remote, tracker, map }, async ({ result, move }) => {
    result.visited = [];
    for (const target of targets) {
      const { status, reason, ...visit } = await followEndfieldTarget({ map, result, move, target, maxSteps });
      if (status !== 'reached') return { ...result, reason };
      result.visited.push(visit);
    }
    return { ...result, status: 'complete' };
  });
}
