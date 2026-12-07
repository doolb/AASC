import { polygonLookup, selectEndfieldStep, followEndfieldTarget, withEndfieldMapSession } from './endfield-map-patrol.js';
import { buildPolygonGraph } from '../computation/navigation/pathfinder.js';
import { chooseEndfieldFrontier, exploreEndfieldFrontier } from './endfield-map-explore.js';

const recoverable = new Set([
  'movement-below-confidence', 'stalled', 'safe-short-step-unavailable', 'no-frontier-verified',
  'incomplete-motion-track', 'minimap-baseline-unconfirmed', 'movement-still-changing',
  'outside-planned-corridor',
]);

// 单会话保留小地图关键帧，每轮保存使用地图的新版本。已试方向在整个会话去重。
export async function runEndfieldMapTraining({ remote, tracker, map, save, loadMap, signal, onProgress = () => {} }) {
  return await withEndfieldMapSession({ remote, tracker, map, minimap: true, signal }, async ({ result, move }) => {
    const summary = { status: 'blocked', rounds: [], newCells: [], initialRevision: map.revision };
    const excluded = [];
    let current = map;
    try {
      // 在线标定采用两个不同方向的已验证走廊。只有实际位移拟合通过才启用小地图坐标。
      const lookup = polygonLookup(map);
      const graph = buildPolygonGraph(map);
      for (let count = 0; count < 12 && !result.localization.calibrated; count += 1) {
        const position = result.position;
        const from = lookup(position);
        if (!from) return { ...summary, ...result, reason: 'calibration-start-outside-known-map' };
        const [, x, z] = from.split(':').map(Number);
        const center = { x: x * 4 + 2, z: z * 4 + 2 };
        const targets = [center, ...[[2.8, 0], [-2.8, 0], [0, 2.8], [0, -2.8]].map(([dx, dz]) => ({ x: position.x + dx, z: position.z + dz }))];
        const choices = targets.flatMap((point) => {
          const to = lookup(point);
          if (!to || (to !== from && !graph[from]?.includes(to))) return [];
          const step = selectEndfieldStep(position, { x: point.x - position.x, z: point.z - position.z }, { polygonIds: [from, to] }, lookup, graph);
          return step ? [step] : [];
        });
        const used = result.steps.map(({ keys }) => keys.join(','));
        choices.sort((a, b) => used.filter((key) => key === a.keys.join(',')).length - used.filter((key) => key === b.keys.join(',')).length);
        const step = choices[0];
        if (!step) return { ...summary, ...result, reason: 'safe-calibration-step-unavailable' };
        const receipt = await move(step, lookup, 'minimap-calibration');
        onProgress({ phase: 'calibration', status: receipt.verification.status, position: result.position, localization: result.localization });
        if (!lookup(result.position)) return { ...summary, ...result, reason: 'calibration-left-known-map' };
        if (receipt.verification.status !== 'progress'
          && ((!recoverable.has(receipt.verification.reason) && receipt.verification.status !== 'stalled') || receipt.mapConfidence < 0.97)) {
          return { ...summary, ...result, reason: receipt.verification.reason ?? receipt.verification.status };
        }
      }
      if (!result.localization.calibrated) return { ...summary, ...result, reason: 'minimap-calibration-unconfirmed' };
      while (!signal?.aborted) {
        const position = result.position;
        if (!chooseEndfieldFrontier({ map: current, position, size: 4, excluded })) {
          return { ...summary, status: 'complete', reason: 'reachable-frontiers-exhausted', position, revision: current.revision, localization: result.localization };
        }
        result.start = position;
        result.steps = [];
        result.blockedTransitions = [];
        result.revision = current.revision;
        delete result.probes;
        delete result.newCells;
        delete result.returnedToStart;
        let round = await exploreEndfieldFrontier({ map: current, result, move, excluded });
        excluded.push(...(round.probes ?? []));
        if (round.newCells?.length && !round.returnedToStart && polygonLookup(current)(result.position)) {
          const returned = await followEndfieldTarget({
            map: current, result, move, target: { id: 'training-return', target: result.start, polygon: polygonLookup(current)(result.start) }, maxSteps: 24,
          });
          round = { ...result, returnedToStart: returned.status === 'reached', status: returned.status === 'reached' ? 'complete' : 'blocked', reason: returned.reason };
        }
        if (round.returnedToStart && (round.newCells?.length || round.blockedTransitions.length)) {
          round = await save(current, round);
          if (!round.savedRevision) return { ...summary, ...round };
          current = await loadMap();
          Object.assign(map, current);
          summary.newCells.push(...round.newCells);
        }
        summary.rounds.push({
          status: round.status, reason: round.reason, probes: round.probes,
          savedRevision: round.savedRevision, position: round.position, steps: round.steps.length,
        });
        onProgress({ phase: 'exploration', ...summary.rounds.at(-1), localization: result.localization });
        if (round.status !== 'complete') {
          const last = round.steps.at(-1);
          const inKnown = polygonLookup(current)(result.position);
          if (!recoverable.has(round.reason) || !inKnown || (last && (last.localizationMethod !== 'map' || last.mapConfidence < 0.97))) {
            return { ...summary, status: 'blocked', reason: round.reason, position: result.position, revision: current.revision, localization: result.localization, lastRound: round };
          }
        }
      }
      return { ...summary, status: 'stopped', reason: 'user-stopped', position: result.position, revision: current.revision, localization: result.localization };
    } catch (error) {
      if (!signal?.aborted) throw error;
      return { ...summary, status: 'stopped', reason: 'user-stopped', position: result.position, revision: current.revision, localization: result.localization };
    }
  });
}
