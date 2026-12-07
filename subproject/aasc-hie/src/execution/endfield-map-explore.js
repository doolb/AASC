import { findPolygonPath } from '../computation/navigation/pathfinder.js';
import { isEndfieldProbePosition } from '../recognition/endfield-map-tracker.js';
import { followEndfieldTarget, polygonLookup, selectEndfieldStep, withEndfieldMapSession } from './endfield-map-patrol.js';

const attemptsLimit = 3;
const retreatLimit = 3;
const stepLimit = 18;
const offsets = [[1, 0], [0, -1], [0, 1], [-1, 0]];
const cellId = (x, z) => `poly:${x}:${z}`;
const cellAt = ({ x, z }, size) => cellId(Math.floor(x / size), Math.floor(z / size));
const distance = (left, right) => Math.hypot(left.x - right.x, left.z - right.z);
const transitionId = ({ from, to }) => `${from}>${to}`;
const shareEdge = (from, to) => {
  const [, x, z] = from.split(':').map(Number);
  const [, nextX, nextZ] = to.split(':').map(Number);
  return Math.abs(x - nextX) + Math.abs(z - nextZ) === 1;
};

const boundaryStep = (position, target, from, to, size, mustCross) => {
  const lookup = (point) => isEndfieldProbePosition(point) ? cellAt(point, size) : undefined;
  const vector = { x: target.x - position.x, z: target.z - position.z };
  return selectEndfieldStep(position, vector, { polygonIds: [from, to] }, lookup, { [from]: [to] }, { mustCross });
};

export function chooseEndfieldFrontier({ map, position, size, excluded = [], blockedTransitions = [] }) {
  const known = new Set(map.tiles.flatMap((tile) => tile.polygons.map(({ id }) => id)));
  const blocked = new Set([...excluded, ...(map.blockedTransitions ?? []), ...blockedTransitions].map(transitionId));
  const candidates = [];
  for (const from of known) {
    const [, xText, zText] = from.split(':');
    const x = Number(xText);
    const z = Number(zText);
    const center = { x: (x + 0.5) * size, z: (z + 0.5) * size };
    for (const [dx, dz] of offsets) {
      const to = cellId(x + dx, z + dz);
      if (known.has(to) || blocked.has(transitionId({ from, to }))) continue;
      const launch = { x: center.x + dx * size * 0.23, z: center.z + dz * size * 0.23 };
      const target = { x: center.x + dx * (size / 2 + 1.25), z: center.z + dz * (size / 2 + 1.25) };
      if (!isEndfieldProbePosition(launch) || !isEndfieldProbePosition(target)) continue;
      const step = cellAt(position, size) === from ? boundaryStep(position, target, from, to, size, true) : undefined;
      if (!step && !boundaryStep(launch, target, from, to, size, true)) continue;
      const route = findPolygonPath(map, position, launch, { blockedTransitions });
      if (route.status !== 'complete') continue;
      candidates.push({ from, to, launch, target, step, routeCost: route.cost + distance(position, launch) });
    }
  }
  candidates.sort((left, right) => Number(Boolean(right.step)) - Number(Boolean(left.step)) || left.routeCost - right.routeCost);
  return candidates[0];
}

const checkReturn = async ({ move, result, frontier, origin, size }) => {
  const lookup = (point) => cellAt(point, size);
  const [, x, z] = frontier.from.split(':').map(Number);
  // 向已知格内侧回撤，避免原落脚点贴近边线时无法选出可靠的最短按键。
  const inset = 1.15;
  const target = {
    x: Math.max(x * size + inset, Math.min((x + 1) * size - inset, origin.x)),
    z: Math.max(z * size + inset, Math.min((z + 1) * size - inset, origin.z)),
  };
  for (let count = 0; count < retreatLimit; count += 1) {
    const args = [result.position, target, frontier.to, frontier.from, size];
    const step = boundaryStep(...args, true) ?? boundaryStep(...args, false);
    if (!step || result.steps.length >= stepLimit) return { reason: 'frontier-retreat-step-unavailable' };
    const receipt = await move(step, lookup, 'frontier-return');
    if (receipt.verification.status !== 'progress') return { reason: receipt.verification.reason ?? receipt.verification.status };
    if (receipt.endPolygon === frontier.from) return { receipt };
  }
  return { reason: 'frontier-retreat-budget-exhausted' };
};

const finishProbe = async ({ map, move, result, entry, receipt, size }) => {
  const retreat = await checkReturn({ move, result, frontier: entry, origin: receipt.start, size });
  if (!retreat.receipt) return { ...result, reason: 'frontier-retreat-unconfirmed', retreatReason: retreat.reason };
  entry.status = 'verified';
  entry.returned = retreat.receipt.end;
  result.newCells.push({ id: entry.to, from: entry.from, position: receipt.end, mapConfidence: receipt.mapConfidence });
  return await finishExploration({ map, move, result });
};

const finishExploration = async ({ map, move, result }) => {
  const returned = await followEndfieldTarget({
    map, result, move, maxSteps: stepLimit, arrivalRadius: 2,
    target: { id: 'exploration-start', target: result.start, polygon: polygonLookup(map)(result.start) },
  });
  result.returnedToStart = returned.status === 'reached';
  if (!result.returnedToStart) return { ...result, reason: returned.reason };
  if (!result.newCells.length) return { ...result, reason: 'no-frontier-verified' };
  return { ...result, status: 'complete' };
};

export async function exploreEndfieldFrontier({ map, result, move, resume, excluded = [] }) {
  const lookup = polygonLookup(map);
  const sizes = new Set(map.tiles.map((tile) => tile.cellSize));
  const [size] = sizes;
  if (sizes.size !== 1 || size !== 4) return { ...result, reason: 'frontier-grid-unsupported' };
  if (!isEndfieldProbePosition(result.position)) return { ...result, reason: 'frontier-start-unconfirmed' };
  if (resume) {
    const entry = Array.isArray(resume.probes) ? resume.probes.at(-1) : undefined;
    const receipt = Array.isArray(resume.steps) ? resume.steps.findLast((step) => step?.target === 'frontier-probe') : undefined;
    if (resume.mapId !== map.mapId || resume.revision !== map.revision
      || entry?.status !== 'provisional' || receipt?.verification?.status !== 'progress'
      || !receipt.start || !receipt.end || !resume.start || !entry.landing
      || lookup(receipt.start) !== entry.from || lookup(receipt.end) || !lookup(resume.start)
      || receipt.from !== entry.from || receipt.endPolygon !== entry.to || receipt.to !== entry.to
      || cellAt(receipt.end, size) !== entry.to || cellAt(result.position, size) !== entry.to
      || !shareEdge(entry.from, entry.to) || !isEndfieldProbePosition(entry.landing)
      || distance(result.position, entry.landing) > 0.75 || distance(result.position, receipt.end) > 0.75) {
      return { ...result, reason: 'frontier-resume-position-disagrees' };
    }
    result.start = resume.start;
    result.probes = [structuredClone(entry)];
    result.newCells = [];
    result.steps.push(structuredClone(receipt));
    return await finishProbe({ map, move, result, entry: result.probes[0], receipt, size });
  }
  if (!lookup(result.position)) return { ...result, reason: 'frontier-start-unconfirmed' };
  const probes = [];
  result.probes = probes;
  result.newCells = [];
  for (let count = 0; count < attemptsLimit && result.steps.length < stepLimit - retreatLimit - 2; count += 1) {
    const frontier = chooseEndfieldFrontier({
      map, position: result.position, size, excluded: [...excluded, ...probes], blockedTransitions: result.blockedTransitions,
    });
    if (!frontier) break;
    const { from, to, launch, target } = frontier;
    const entry = { from, to };
    probes.push(entry);
    let step = frontier.step;
    if (!step) {
      const approach = await followEndfieldTarget({
        map, result, move, maxSteps: stepLimit - retreatLimit - 3, arrivalRadius: 1.2,
        target: { id: 'frontier-approach', target: launch, polygon: from },
      });
      if (approach.status !== 'reached') return { ...result, reason: approach.reason };
      step = boundaryStep(result.position, target, from, to, size, true);
    }
    if (!step) {
      entry.status = 'launch-step-unavailable';
      continue;
    }
    const origin = result.position;
    const receipt = await move(step, (point) => cellAt(point, size), 'frontier-probe');
    const { verification } = receipt;
    if (verification.blockedTransition) result.blockedTransitions.push(verification.blockedTransition);
    entry.status = verification.status;
    if (receipt.endPolygon === from && (
      verification.status === 'progress' || verification.status === 'rollback'
      || (verification.status === 'stalled' && distance(origin, receipt.end) <= 1.35)
    )) {
      if (entry.status === 'progress') entry.status = 'stayed-in-known-cell';
      continue;
    }
    if (verification.status !== 'progress' || receipt.endPolygon !== to) {
      return { ...result, reason: verification.reason ?? 'frontier-landing-unconfirmed' };
    }
    entry.status = 'provisional';
    entry.landing = receipt.end;
    if (!isEndfieldProbePosition(receipt.end)) return { ...result, reason: 'frontier-landing-outside-localization-range' };
    return await finishProbe({ map, move, result, entry, receipt, size });
  }
  return await finishExploration({ map, move, result });
}

export async function runEndfieldMapExplore({ remote, tracker, map, resume }) {
  return await withEndfieldMapSession({ remote, tracker, map }, ({ result, move }) => exploreEndfieldFrontier({ map, result, move, resume }));
}
