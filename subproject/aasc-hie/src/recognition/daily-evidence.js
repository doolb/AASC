// 白名单覆盖截图、事件、调试图与回放元数据。绝不序列化原始对象、任意字符串、OCR 结果或节点树。
const numeric = new Set([
  'frameSeq', 'observedAt', 'capturedAt', 'score', 'confidence', 'ratio', 'checkedRatio', 'activity', 'required',
  'level', 'levelCap', 'value', 'delta', 'step', 'steps', 'round', 'clicks', 'check', 'balance', 'claimedCount',
  'blockedCount', 'durationMs', 'x', 'y', 'width', 'height', 'index',
]);
const flags = new Set(['verified', 'matched', 'ownerMatched', 'nameMatched', 'observeOnly', 'normalized', 'dryRun']);
const containers = new Set(['candidate', 'candidates', 'gifts', 'point', 'clickPoint', 'bounds', 'markerBounds', 'ui']);
const identifiers = new Set([
  'moduleId', 'profileId', 'gameId', 'kind', 'id', 'stateId', 'assetId', 'topmost', 'state', 'visual',
  'status', 'reason', 'scene', 'source', 'evidence', 'anomaly', 'operation',
]);
const codePattern = /^[a-z][a-z0-9_-]{0,63}$/;

export const safeCode = (value) => typeof value === 'string' && codePattern.test(value)
  && !/\d{4}|(?:^|[-_])(?:uid|account|token|password)(?:[-_]|$)/i.test(value) ? value : undefined;

export function evidenceFields(value, depth = 0) {
  if (!value || typeof value !== 'object' || ArrayBuffer.isView(value) || depth > 4) return {};
  if (Array.isArray(value)) return value.slice(0, 64).map((item) => evidenceFields(item, depth + 1));
  const out = {};
  for (const [key, field] of Object.entries(value)) {
    if (numeric.has(key) && Number.isFinite(field)) out[key] = field;
    if (flags.has(key) && typeof field === 'boolean') out[key] = field;
    if (identifiers.has(key) && safeCode(field)) out[key] = field;
    if (containers.has(key)) out[key] = evidenceFields(field, depth + 1);
    if (key === 'roi' && Array.isArray(field) && field.length === 4 && field.every(Number.isFinite)) out.roi = [...field];
  }
  return out;
}

// 只允许已识别场景采用已标定遮罩。场景未知仍保留结构化诊断，禁止把屏幕原图写入异常路径。
export function dailyExportPolicy(policy, scene) {
  if (!policy?.strict) return policy ?? null;
  const extra = scene === 'game' ? [] : policy.sceneRegions?.[scene];
  if (!Array.isArray(extra)) return null;
  return {
    profiles: policy.profiles.map((profile) => ({ ...profile, regions: [...profile.regions, ...extra] })),
  };
}

export function navigationScene(profile, observation) {
  const id = observation.topmost;
  if (!id || observation.unknowns?.includes('ambiguous-page')) return 'unknown';
  if (['mine', 'cloudgame-home', 'my-page', 'server-select', 'ad-offer'].includes(id)) return 'cloud-home';
  if (profile.gameId === 'netease-cloud-ad' || id === 'game-running') return 'unknown';
  return 'game';
}
