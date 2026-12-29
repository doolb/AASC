import { createHash } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NavigationPackageRepository } from '../package/package-repository.js';
import { validateNavigationPackage } from '../package/package-validator.js';
import { ProfileRegistry } from '../runtime/profile-registry.js';
import { withInputMode } from '../execution/input-guard.js';
import { NavigationPageRecognizer } from './navigation-page-recognizer.js';
import { inspectGift } from './reward-evidence.js';
import { evidenceFields, safeCode } from './daily-evidence.js';
import { loadReplayTrace, readEvidenceFile } from './execution-trace-recorder.js';
import { VisionPipeline, cropRgbaRegion, encodeRgbaToPng, resolveRoiRect } from './vision-pipeline.js';

const packages = fileURLToPath(new URL('../../data/packages/', import.meta.url));
const unit = (v) => Number.isFinite(v) && v >= 0 && v <= 1;
const validRect = (v) => Array.isArray(v) && v.length === 4 && v.every(unit) && v[2] > v[0] && v[3] > v[1];
const validPoint = (p) => p?.normalized === true && unit(p.x) && unit(p.y);
const round = (n) => Math.round(n * 10000) / 10000;
const clean = (value) => safeCode(value) ?? 'unknown';
const handoffs = new Set(['handoff-ai', 'handoff-human', 'abort-handoff', 'uncertain', 'aborted', 'timeout']);
const verified = new Set(['completed', 'already-completed', 'already-claimed', 'ready']);
const readJson = async (dir, file) => JSON.parse(await readEvidenceFile(dir, file));

async function navigation(profile) {
  const id = profile.navigationPackage;
  if (!safeCode(id)) throw new Error('missing-navigation-package');
  const path = join(packages, id.replace(/-ui$/, '') + '.nav.md');
  const nav = await new NavigationPackageRepository().load(path);
  if (nav.metadata.id !== id || nav.dailyProfileId !== profile.id) throw new Error('navigation-profile-conflict');
  // 只查机器读取的当前目标，导航包正文中的历史记录不参与本次选择。
  const knowledge = (key) => nav.operationalKnowledge?.items?.find((item) => item.id === key)?.description ?? '';
  const expected = {
    endfield: [['weapon-target', profile.dailyTargets?.weaponOwner], ['daily-upgrade', profile.dailyTargets?.operator]],
    'blue-star': [['entry', profile.packageName]],
  };
  if (expected[profile.gameId]?.some(([key, value]) => !value || !knowledge(key).includes(value))) {
    throw new Error('navigation-target-conflict');
  }
  return nav;
}

export async function checkDailyProfiles(registry = null) {
  const profiles = (registry ?? await ProfileRegistry.load()).list();
  const rows = [];
  for (const p of profiles) {
    const nav = p.navigationPackage ? await navigation(p) : null;
    const diagnostics = nav ? validateNavigationPackage(nav) : [];
    if (diagnostics.some((d) => d.severity === 'error')) throw new Error('invalid-navigation:' + p.id);
    rows.push({
      profileId: p.id, gameId: p.gameId, platform: p.platform, navigationPackage: nav?.metadata.id,
      markerStates: nav?.states.filter((s) => s.markers?.length).length ?? 0,
      increments: Object.keys(p.increments ?? {}), rewards: Object.keys(p.rewardModules ?? {}),
      pending: p.calibrationPending ?? [],
    });
  }
  return { status: 'checked', count: rows.length, profiles: rows };
}

/** 支持执行追踪和 nav-observe 的离线证据。原图未脱敏、越界路径和摘要不符均拒绝。 */
async function loadSession(dir, registry, files) {
  const labels = files.includes('labels.json') ? await readJson(dir, 'labels.json') : {};
  if (files.includes('trace.json')) {
    const { trace, frames } = await loadReplayTrace(dir);
    const profile = registry.resolve({ profileId: trace.goal.profileId ?? labels.profileId, gameId: trace.goal.gameId });
    const durationMs = trace.finishedAt - trace.startedAt;
    if (!Number.isFinite(durationMs) || durationMs < 0) throw new Error('invalid-trace-time');
    return {
      profile, frames, labels, records: trace.records, durationMs, status: clean(trace.summary.status),
      dryRun: trace.goal.dryRun !== false, reason: clean(trace.summary.reason),
    };
  }
  const record = await readJson(dir, 'observation.json');
  const profile = registry.resolve({ navigationPackage: record.navigationPackage?.id });
  const frames = [];
  if (record.frame?.file) {
    if (record.screenshot?.status !== 'redacted' || record.frame.file !== 'frame.png') throw new Error('unredacted-evidence');
    const buffer = await readEvidenceFile(dir, record.frame.file);
    if (createHash('sha256').update(buffer).digest('hex') !== record.frame.exportedSha256) throw new Error('evidence-digest-mismatch');
    frames.push({ index: 1, buffer, details: evidenceFields(record.observation), label: 'navigation' });
  }
  return { profile, labels, frames, records: [{ index: 1, details: evidenceFields(record.observation) }],
    durationMs: 0, status: 'observation', dryRun: true };
}

function pathValue(profile, path) {
  const parts = String(path).split('.');
  if (!['increments', 'rewardModules', 'lists', 'details', 'shutdown', 'equippedTransitions', 'session'].includes(parts[0])) {
    throw new Error('unsupported-calibration-path');
  }
  return parts.reduce((value, part) => {
    if (!/^\w+$/.test(part) || !value || !Object.hasOwn(value, part)) throw new Error('unknown-calibration-path');
    return value[part];
  }, profile);
}

/** 输出只读差异。矩形按中心平移，不能越出归一化边界，过大或歧义偏移交人工检查。 */
export function comparePosition(profile, path, point, tolerance = .018) {
  const current = pathValue(profile, path);
  if (!validPoint(point) || !unit(tolerance) || !(validRect(current) || validPoint(current))) throw new Error('invalid-calibration-geometry');
  const rect = validRect(current);
  const x = rect ? (current[0] + current[2]) / 2 : current.x;
  const y = rect ? (current[1] + current[3]) / 2 : current.y;
  const dx = round(point.x - x);
  const dy = round(point.y - y);
  const distance = round(Math.hypot(dx, dy));
  const drift = distance > tolerance;
  const proposed = rect ? current.map((n, i) => round(n + (i % 2 ? dy : dx)))
    : { normalized: true, x: point.x, y: point.y };
  const eligible = drift && distance <= .20 && (!rect || validRect(proposed));
  return { path, current, dx, dy, distance, drift, requiresReview: drift, ...(eligible ? { proposed } : {}) };
}

async function templateProbe(vision, packet, sample, frame) {
  if (sample.reference === sample.index) throw new Error('self-reference-template');
  if (!validRect(sample.templateRoi) || (sample.searchRoi && !validRect(sample.searchRoi))) throw new Error('invalid-template-roi');
  const reference = frame(sample.reference);
  const patch = cropRgbaRegion(reference.image, resolveRoiRect(sample.templateRoi, reference));
  const threshold = sample.threshold ?? .9;
  if (patch.width < 3 || patch.height < 3 || !unit(threshold) || threshold < .75) throw new Error('invalid-template');
  // 纯色补丁（尤其全黑遮罩）没有定位价值，不能当作正样本。
  let varied = false;
  for (let i = 4; i < patch.data.length; i += 4) {
    if ([0, 1, 2].some((channel) => Math.abs(patch.data[i + channel] - patch.data[channel]) > 12)) {
      varied = true;
      break;
    }
  }
  if (!varied) return { state: 'unknown', reason: 'flat-template' };
  const hits = await vision.matchRoiMany(packet, sample.searchRoi ?? [0, 0, 1, 1],
    { buffer: encodeRgbaToPng(patch), threshold }, { maxMatches: 3 });
  if (!hits.length) return { state: 'absent' };
  if (hits.length > 1 && hits[0].score - hits[1].score < .05) return { state: 'unknown', reason: 'ambiguous-template' };
  const { rect, score } = hits[0];
  return {
    state: 'present', score: round(score),
    point: { normalized: true, x: round((rect.x + rect.width / 2) / packet.width), y: round((rect.y + rect.height / 2) / packet.height) },
  };
}

function buildSamples(session) {
  const manual = session.labels.samples ?? [];
  if (!Array.isArray(manual)) throw new Error('invalid-labels');
  const samples = [...manual];
  for (const f of session.frames) {
    if (f.label === 'navigation' && !samples.some((s) => s.kind === 'navigation')) {
      samples.push({ kind: 'navigation', index: f.index });
    }
    for (const gift of f.details.gifts ?? []) {
      if (manual.some((s) => s.kind === 'gift' && s.index === f.index && s.id === gift.id)) continue;
      samples.push({ kind: 'gift', moduleId: f.details.moduleId, index: f.index, id: gift.id });
    }
  }
  return samples;
}

async function evaluateSession(session, options) {
  const { profile } = session;
  const vision = new VisionPipeline();
  const frames = new Map(session.frames.map((f) => [f.index, f]));
  const frame = (index) => {
    const src = frames.get(index);
    if (!src) throw new Error('missing-review-frame');
    return vision.normalizeFrame(src);
  };
  let recognizer;
  const probes = {
    gift: (sample, packet, details) => {
      const module = profile.rewardModules[sample.moduleId ?? details.moduleId];
      const target = module?.glowTargets?.find((g) => g.id === sample.id);
      if (!target) throw new Error('unknown-gift');
      const hit = inspectGift(vision, packet, target, sample.activity ?? details.activity);
      return { ...evidenceFields(hit), recorded: details.gifts?.find((g) => g.id === hit.id)?.state };
    },
    navigation: async (sample, packet) => {
      recognizer ??= new NavigationPageRecognizer({ navigationPackage: await navigation(profile) });
      const result = await recognizer.observe(packet.rawBuffer, { includeMarkerBounds: true });
      return { state: clean(result.topmost), score: result.confidence, ...evidenceFields(result) };
    },
    template: (sample, packet) => templateProbe(vision, packet, sample, frame),
    // 允许宿主注入纯离线模型。未注入时，只能核对历史结论，不把历史记录冒充新的 OCR 实测。
    outcome: async (sample, packet, details) => {
      if (options.recognize) return evidenceFields(await options.recognize(packet, profile, details));
      return { state: details.state ?? details.topmost ?? details.reason ?? session.status, recordedOnly: true };
    },
  };
  const comparisons = [];
  try {
    for (const sample of buildSamples(session)) {
      const { index, kind, expected } = sample;
      if (!Number.isSafeInteger(index) || !Object.hasOwn(probes, kind) || (expected != null && !safeCode(expected))) {
        throw new Error('invalid-review-label');
      }
      const source = frames.get(index);
      const record = session.records.find((entry) => entry.index === index);
      const recorded = kind === 'outcome' && !options.recognize && record;
      const packet = recorded ? undefined : frame(index);
      const observed = await probes[kind](sample, packet, source?.details ?? evidenceFields(record?.details));
      const state = clean(observed.state);
      // 不允许用标注的期望位置冒充本次匹配中心，尤其是未命中和多匹配场景。
      const actual = validPoint(observed.point) && !observed.recordedOnly && !['absent', 'unknown'].includes(state)
        ? observed.point : undefined;
      const agrees = expected == null ? null : expected === state;
      const drift = sample.path && actual && agrees !== false
        ? comparePosition(profile, sample.path, actual, sample.tolerance) : undefined;
      comparisons.push({ index, kind, ...observed, state, expected, agrees, drift });
    }
    // 实际识别到按钮后，自动与锚点比对。只比较唯一候选，不能猜测多个按钮之间的对应关系。
    for (const source of frames.values()) {
      const { moduleId, candidates, operation, point } = source.details;
      const anchors = profile.rewardModules?.[moduleId]?.anchors;
      const commit = source.label === 'increment-before-commit' && profile.increments?.[operation]?.confirmPoint;
      const reward = anchors?.length === 1 && candidates?.length === 1;
      const candidate = commit ? point : reward ? candidates[0].point : null;
      if (!Number.isFinite(candidate?.x) || !Number.isFinite(candidate?.y)) continue;
      const { width, height } = frame(source.index);
      const path = commit ? 'increments.' + operation + '.confirmPoint' : 'rewardModules.' + moduleId + '.anchors.0.point';
      const drift = comparePosition(profile, path, candidate.normalized ? candidate
        : { normalized: true, x: round(candidate.x / width), y: round(candidate.y / height) });
      comparisons.push({ index: source.index, kind: 'anchor', recordedOnly: true, drift, agrees: null });
    }
    return comparisons;
  } finally {
    recognizer?.dispose();
    vision.clearCaches();
  }
}

function stats(rows) {
  const live = rows.filter((r) => !r.dryRun);
  const completed = live.filter((r) => verified.has(r.status)).length;
  const checks = rows.flatMap((r) => r.comparisons).filter((r) => typeof r.agrees === 'boolean');
  return {
    sessions: rows.length, dryRuns: rows.length - live.length, executions: live.length, verified: completed,
    completionRate: live.length ? round(completed / live.length) : null,
    handoffs: live.filter((r) => handoffs.has(r.status)).length,
    humanHandoffs: live.filter((r) => r.status === 'handoff-human').length,
    durationMs: live.reduce((sum, r) => sum + r.durationMs, 0),
    reviewed: checks.length, mismatches: checks.filter((r) => !r.agrees).length,
    replayed: checks.filter((r) => !r.recordedOnly).length,
    withheld: rows.reduce((sum, row) => sum + row.withheld, 0),
  };
}

/** 仅扫描指定目录或其直接子目录，不跟随链接。所有诊断只返回序号和受限状态。 */
export async function replayDaily(root, options = {}) {
  return withInputMode(true, async () => {
    const registry = options.registry ?? await ProfileRegistry.load();
    const base = resolve(root);
    const entries = await readdir(base, { withFileTypes: true });
    const hasRecord = (names) => names.includes('trace.json') || names.includes('observation.json');
    const dirs = hasRecord(entries.map((entry) => entry.name)) ? [base]
      : entries.filter((entry) => entry.isDirectory()).map((entry) => join(base, entry.name)).sort();
    const sessions = [];
    const errors = [];
    for (const [number, dir] of dirs.entries()) {
      try {
        const files = await readdir(dir);
        if (!hasRecord(files)) continue;
        const data = await loadSession(dir, registry, files);
        const { profile, dryRun, status, reason, durationMs } = data;
        const comparisons = await evaluateSession(data, options);
        const withheld = data.records.filter((r) => r.screenshot?.status === 'withheld').length
          + Number(data.status === 'observation' && !data.frames.length);
        sessions.push({
          number, profileId: profile.id, gameId: profile.gameId, dryRun, status, reason, durationMs,
          frames: data.frames.length, withheld, comparisons,
        });
      } catch (error) {
        errors.push({ number, reason: safeCode(error.message) ?? 'invalid-evidence' });
      }
    }
    const games = Object.fromEntries([...new Set(sessions.map((s) => s.gameId))]
      .map((id) => [id, stats(sessions.filter((s) => s.gameId === id))]));
    const suggestions = sessions.flatMap((session) => session.comparisons.filter((r) => r.drift?.drift)
      .map((r) => ({ profileId: session.profileId, number: session.number, index: r.index, ...r.drift })));
    const mismatches = Object.values(games).reduce((total, row) => total + row.mismatches, 0);
    const status = errors.length ? 'invalid' : !sessions.length ? 'no-samples' : mismatches || suggestions.length ? 'review' : 'checked';
    return { status, games, sessions, suggestions, errors };
  });
}
