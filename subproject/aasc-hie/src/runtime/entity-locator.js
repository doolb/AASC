import { guardDriver, isReadOnly } from '../execution/input-guard.js';
import { boxCenter, containsPoint, localizedBox, readArea, tapAndRead, unsafeScreen } from './daily-vision.js';

/** 规范化实体名称文本（去空白、去常见 OCR 标点噪点）。 */
export const normalizeEntityName = (text) => String(text ?? '')
  .replace(/[\s·•\-_:：|｜【】[\]()（）]/g, '')
  .trim();

/** 解析等级与上限（支持 "42/60"、"Lv.42/60"、"Lv42"、"59 级"）。 */
export const parseLevelPair = (text) => {
  const clean = String(text ?? '').replace(/,/g, '').trim();
  const none = { current: null, cap: null, atCap: false };
  const labels = [...clean.matchAll(/(?:lv\.?|等级)\s*[:：]?\s*(\d{1,3})(?!\d)(?:\s*\/\s*(\d{1,3})(?!\d))?/gi)];
  if (labels.length > 1) return none;
  const labelled = labels[0];
  const suffix = clean.match(/(?<!\d)(\d{1,3})\s*级/);
  const pairs = [...clean.matchAll(/(?<![\d/])(\d{1,3})\s*\/\s*(\d{1,3})(?!\d)/g)];
  const pair = labelled ?? suffix ?? (pairs.length === 1 && !/经验|EXP/i.test(clean) ? pairs[0] : null)
    ?? clean.match(/^(\d{1,3})$/);
  if (!pair) return none;
  const current = Number(pair[1]);
  const cap = pair[2] == null ? null : Number(pair[2]);
  if (current <= 0 || (cap != null && current > cap)) return none;
  return { current, cap, atCap: cap != null && current === cap };
};

/** 全屏文本只允许独立实体名、紧邻等级的名字，防止“兰香子乙”命中“兰香子”。 */
export function containsEntityName(text, name) {
  if (!name || typeof name !== 'string') return false;
  const escaped = name.replace(/[.*+?^{}$()|[\]\\]/g, '\\$&');
  return new RegExp('(?<![\\p{L}\\p{N}])' + escaped
    + '(?=$|[^\\p{L}\\p{N}]|(?:Lv\\.?|等级)\\s*\\d|\\d{1,3}(?:级|/))', 'iu').test(text);
}

/** 判断识别文本是否匹配目标名或其 OCR 容错别名列表。 */
export const matchesEntityName = (observedText, targetName, aliases = []) => {
  const normObserved = normalizeEntityName(observedText);
  if (!normObserved) return false;
  const targets = [targetName, ...aliases].map(normalizeEntityName).filter(Boolean);
  return targets.some((candidate) => normObserved === candidate || (normObserved.startsWith(candidate)
    && /^(?:(?:Lv\.?|等级)\d{1,3}|\d{1,3}(?:级|\/\d{1,3}))(?![\p{L}\d])/iu.test(normObserved.slice(candidate.length))));
};

/**
 * 通用对象查找与详情页二次核验器。
 * 流程：列表/网格遍历筛选候选 → 点选打开详情页 → 详情页 ROI 二次核对姓名/等级/上限/所属装备 → 失配回退继续找。
 */
export class EntityLocator {
  constructor(options = {}) {
    if (!options.vision) throw new Error('VisionPipeline is required');
    if (!options.traverser) throw new Error('ScrollListTraverser is required');
    if (!options.driver) throw new Error('tap/back driver is required');
    this.vision = options.vision;
    this.traverser = options.traverser;
    this.driver = guardDriver(options.driver);
    this.now = options.now ?? (() => Date.now());
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  /** 对单个详情页帧执行强制二次核验（仅裁剪配置 ROI，不做整屏 OCR）。 */
  async verifyDetailPage(packet, detailSpec, query) {
    if (!detailSpec?.nameRoi) throw new Error('detailSpec.nameRoi is required');
    const nameOcr = await readArea(this.vision, packet, detailSpec.nameRoi, 320);
    const levelOcr = detailSpec.levelRoi
      ? await readArea(this.vision, packet, detailSpec.levelRoi, 256)
      : { text: '', boxes: [] };
    const observedName = normalizeEntityName(nameOcr.text);
    const matched = matchesEntityName(nameOcr.text, query.name, query.aliases);
    const levelInfo = parseLevelPair(levelOcr.text);

    const extra = {};
    for (const field of detailSpec.extraFields ?? []) {
      const fieldOcr = await readArea(this.vision, packet, field.roi, 256);
      extra[field.id] = { text: fieldOcr.text, boxes: fieldOcr.boxes };
    }

    const ownerText = extra.owner?.text?.replace(/^.*?(?:持有人|装备者|装备于|所属)[：:\s]*/, '');
    const ownerMatched = !query.expectedOwner || (ownerText
      ? matchesEntityName(ownerText, query.expectedOwner, query.ownerAliases)
      : query.verifiedOwnerLink === true);

    return {
      matched: matched && ownerMatched && (!detailSpec.levelRoi || levelInfo.current !== null),
      entityType: query.entityType,
      nameMatched: matched,
      ownerMatched,
      name: matched ? query.name : observedName,
      observedName,
      rawNameText: nameOcr.text,
      level: levelInfo.current,
      levelCap: levelInfo.cap,
      atCap: levelInfo.atCap,
      rawLevelText: levelOcr.text,
      extra,
      frameSeq: packet.frameSeq,
      capturedAt: packet.capturedAt,
    };
  }


  /** 文字与头像仅负责找候选。六列网格、纵列行距等只用于筛选和去重，绝不按历史格号选择。 */
  async candidates(packet, spec, query) {
    const ocr = await readArea(this.vision, packet, spec.viewportRoi, spec.ocrShortSide ?? 640);
    const items = [...ocr.boxes];
    if (query.avatarTemplate) {
      const matches = await this.vision.matchRoiMany(packet, spec.viewportRoi, query.avatarTemplate);
      for (const match of matches) {
        if (match.matched && match.score >= (spec.avatarMinScore ?? .93)) {
          items.push({ text: query.name, score: match.score, bounds: match.rect, avatar: true });
        }
      }
    }
    const [left, top, right] = spec.viewportRoi;
    const selected = new Map();
    for (const item of items) {
      if (!localizedBox(item, packet) || !matchesEntityName(item.text, query.name, query.aliases)) continue;
      const point = boxCenter(item);
      if (!containsPoint(spec.viewportRoi, point, packet)) continue;
      const x = point.x / packet.width;
      const y = point.y / packet.height;
      const col = spec.columns ? Math.floor((x - left) * spec.columns / (right - left)) : 0;
      const row = spec.rowSpacing ? Math.floor((y - top) / spec.rowSpacing) : point.y;
      if (spec.itemCenterX && Math.abs(spec.itemCenterX - x) > (right - left) / 2) continue;
      if (spec.firstRowY && y < spec.firstRowY - .065) continue;
      const key = [row, col, spec.mode === 'horizontal-list' ? point.x : ''].join('/');
      const score = item.score ?? 1;
      if (selected.get(key)?.score >= score) continue;
      selected.set(key, { stableKey: key, label: item.text, clickPoint: point, bounds: item.bounds, score });
    }
    return [...selected.values()];
  }

  async locateAndVerify(gameProfile, query, trace, options = {}) {
    const listSpec = gameProfile.lists?.[query?.entityType];
    const detailSpec = gameProfile.details?.[query?.entityType];
    if (!query?.name || !listSpec || !detailSpec) {
      return { found: false, verified: false, reason: 'missing-entity-profile' };
    }
    const dryRun = isReadOnly() || options.dryRun !== false;
    const mismatches = [];
    const seen = new Set();
    const result = await this.traverser.traverse({
      ...listSpec, dryRun,
      itemExtractor: listSpec.itemExtractor ?? (async (packet) => this.candidates(packet, listSpec, query)),
    }, {
      onBatch: async (packet, items) => {
        const screen = await readArea(this.vision, packet);
        if (unsafeScreen.test(screen.text)) return { action: 'stop', payload: { reason: 'unsafe-entity-page' } };
        const candidates = items.filter((item) => matchesEntityName(item.label, query.name, query.aliases))
          .filter((item) => !seen.has(item.stableKey)).sort((a, b) => b.score - a.score);
        const candidate = candidates[0];
        await trace?.recordFrame?.('entity-candidates', packet, {
          scene: candidates.length ? 'game' : 'unknown', roi: listSpec.viewportRoi, candidates,
        });
        if (!candidate) return { action: 'continue' };
        if (dryRun) return { action: 'stop', payload: { planned: true, candidate } };
        const detailPacket = await tapAndRead(this, packet, candidate.clickPoint, detailSpec.settleMs);
        const verified = await this.verifyDetailPage(detailPacket, detailSpec, query);
        await trace?.recordFrame?.('entity-detail', detailPacket, {
          scene: verified.matched ? 'game' : 'unknown', candidate, verified,
        });
        if (verified.matched) return { action: 'stop', payload: { verified, candidate, detailPacket } };
        mismatches.push({ candidate: candidate.label, observedName: verified.observedName });
        seen.add(candidate.stableKey);
        // 分栏布局保留列表。其他页面仅在确认详情身份后才允许返回。重新抓帧，丢弃旧坐标。
        if (detailSpec.splitView && candidates.length > 1) return { action: 'reset-scan' };
        if (detailSpec.closePoint && !detailSpec.splitView && verified.name && verified.level && candidates.length > 1) {
          await tapAndRead(this, detailPacket, detailSpec.closePoint, detailSpec.settleMs);
          return { action: 'reset-scan' };
        }
        return { action: 'stop', payload: { reason: 'entity-detail-mismatch' } };
      },
    });
    const { candidate, verified, detailPacket, planned, reason } = result.payload ?? {};
    return {
      found: Boolean(candidate), verified: Boolean(verified), detail: verified, candidate, detailPacket,
      steps: result.steps, mismatches, planned, reason: reason ?? result.reason ?? result.status,
    };
  }
}
