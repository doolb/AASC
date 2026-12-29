import { guardDriver, isReadOnly } from '../execution/input-guard.js';
import { containsEntityName, parseLevelPair } from './entity-locator.js';
import { locateButton, matchesAll, matchesAny, readArea, tapAndRead, unsafeScreen } from './daily-vision.js';

const forbidden = /突破|精英化|充值|购买|月卡|付费|消耗武器|一键满级|一键填充|自动选择|吞噬|钻石补充|道具详情|材料说明/;
const insufficient = /不足|缺少|不够|超出上限/;
const normalizedNumbers = (text) => String(text ?? '').replace(/(?<=\d),(?=\d{3}\b)/g, '');

// 只接受明确的资源名和成对的持有、需要量。禁止从经验进度、等级对或任意两个数字推算库存。
export function readResource(text, pattern) {
  if (!pattern) return null;
  const source = normalizedNumbers(text);
  const resource = '(?<![\\p{L}\\p{N}])(?:' + pattern + ')';
  const formats = [
    [new RegExp(resource + '\\s*[:：]?\\s*(?:持有|库存|拥有)?\\s*(\\d+)\\s*(?:/|[,，]?\\s*(?:需要|需|消耗))\\s*(\\d+)(?![\\d.])', 'gu'), false],
    [new RegExp(resource + '\\s*(?:需要|消耗|需)\\s*(\\d+)\\s*[,，]?\\s*(?:持有|库存|拥有)\\s*(\\d+)(?![\\d.])', 'gu'), true],
  ];
  const pairs = formats.flatMap(([pattern, reverse]) => Array.from(source.matchAll(pattern), (m) => ({
    held: Number(m[reverse ? 2 : 1]), required: Number(m[reverse ? 1 : 2]),
  })));
  const pair = pairs[0];
  return pairs.length === 1 && Number.isSafeInteger(pair.held) && Number.isSafeInteger(pair.required) ? pair : null;
}

function parsePreview(text, spec, before) {
  const str = normalizedNumbers(text).trim();
  if (spec.quantitySource === 'remaining') {
    const counts = [...str.matchAll(/(?:剩余|可品尝)\s*(?:次数)?\s*[:：]?\s*(\d+)/g)];
    const m = counts.length === 1 ? counts[0] : null;
    return { remaining: m ? Number(m[1]) : null, delta: m && Number(m[1]) > 0 ? 1 : null };
  }
  if (spec.valueMode === 'hours') {
    // 4/24/72 小时经常同时可见，仅接受单一预览或带明确选中标识的时长。
    const selected = [...str.matchAll(/(?:已选中?|当前|选择时长|✓)\s*[:：]?\s*(\d{1,2})\s*(?:小时|h)/gi)];
    const m = selected.length === 1 ? selected[0] : str.match(/^(\d{1,2})\s*(?:小时|h)$/i);
    return { delta: m ? Number(m[1]) : null };
  }
  if (spec.valueMode === 'level') {
    const arrows = [...str.matchAll(/(?<!\d)(\d{1,3})\s*(?:->|→|=>)\s*(\d{1,3})(?!\d)/g)];
    const parsed = parseLevelPair(str);
    const from = arrows.length ? Number(arrows[0][1]) : before.level;
    const to = arrows.length ? Number(arrows[0][2]) : parsed.current;
    if (arrows.length > 1 || from !== before.level || !Number.isInteger(to)
      || (before.levelCap && to > before.levelCap) || (!arrows.length && /→|->|=>/.test(str))) return { delta: null };
    return { previewValue: to, delta: to - before.level };
  }
  const m = str.match(/^(?:次数|份数|数量)?\s*[:：x×]?\s*(\d{1,3})\s*(?:次|份)?$/);
  return { delta: m ? Number(m[1]) : null };
}

function costEvidence(raw, spec, value) {
  if (spec.quantitySource === 'remaining') {
    const sufficient = Number.isInteger(value.remaining) && value.remaining >= 1;
    return { materialsSufficient: sufficient, material: { held: value.remaining, required: 1 } };
  }
  const rule = spec.cost ?? {};
  const material = readResource(raw, rule.materialPattern);
  const currency = rule.currencyPattern ? readResource(raw, rule.currencyPattern) : undefined;
  const costs = rule.currencyPattern ? [material, currency] : [material];
  const insufficientAmount = costs.some((item) => item && item.held < item.required);
  const materialsSufficient = costs.every((item) => item && item.required > 0 && item.held >= item.required)
    && (rule.required == null || material.required === rule.required);
  return { material, currency, insufficientAmount, materialsSufficient };
}

const fail = (reason, packet, preview, clicks) => ({ ok: false, reason, packet, preview, clicks });

/** 只负责调节并重新读取预览。最终提交由 SafeIncrementExecutor 独占。 */
export class QuantityController {
  constructor({ vision, driver, now = Date.now, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }) {
    this.vision = vision;
    this.driver = guardDriver(driver);
    this.now = now;
    this.sleep = sleep;
  }

  async readPreview(packet, spec, before) {
    const panel = await readArea(this.vision, packet, spec.panelRoi, 720);
    const target = await readArea(this.vision, packet, spec.previewValueRoi, 320);
    const cost = spec.costRoi ? await readArea(this.vision, packet, spec.costRoi, 480) : { text: '' };
    const text = [panel.text, target.text, cost.text].join(' ');
    const parsed = parsePreview(target.text, spec, before);
    const proof = costEvidence(cost.text, spec, parsed);
    const forbiddenHit = unsafeScreen.test(text) || forbidden.test(text) || matchesAny(text, spec.forbiddenPatterns)
      || matchesAny(panel.text, spec.blockedPanelPatterns);
    const selection = matchesAny(panel.text, spec.selectionPatterns);
    const panelVerified = matchesAll(panel.text, spec.panelPatterns) && (!spec.product || containsEntityName(panel.text, spec.product));
    const identity = !['level', 'hours'].includes(spec.valueMode) || containsEntityName(panel.text, before.name);
    return {
      ...parsed, ...proof, panel, selection, panelVerified, identity, forbiddenHit,
      previewValue: parsed.previewValue ?? parsed.delta,
      rawCostText: cost.text, rawPreviewText: target.text,
      insufficient: insufficient.test(text) || proof.insufficientAmount,
    };
  }

  adjustment(packet, spec, preview, exactDelta) {
    const { delta, panel } = preview;
    if (spec.valueMode === 'hours') {
      const button = locateButton(packet, panel, { patterns: [spec.optionPattern] });
      if (spec.optionPoint && button && (Math.abs(button.x / packet.width - spec.optionPoint.x) > .06
        || Math.abs(button.y / packet.height - spec.optionPoint.y) > .06)) return null;
      return button;
    }
    if (spec.valueMode === 'level' && (delta < 0 || delta > exactDelta)) return null;
    if (spec.materialSelection) {
      if (!preview.material || preview.material.held <= preview.material.required) return null;
      return locateButton(packet, panel, { patterns: ['^(?:' + spec.cost.materialPattern + ')$'] });
    }
    if (spec.adjustPatterns) return locateButton(packet, panel, { patterns: spec.adjustPatterns });
    if (delta > exactDelta && exactDelta === 1 && spec.minimumPoint) return spec.minimumPoint;
    return delta < exactDelta ? spec.plusPoint : spec.minusPoint;
  }

  async calibrate(initial, spec, before, { exactDelta, dryRun = true }, trace) {
    let packet = initial;
    let prev;
    const limit = Math.max(0, Math.min(32, spec.maxAdjustClicks ?? 12));
    for (let clicks = 0; clicks <= limit; clicks += 1) {
      const preview = await this.readPreview(packet, spec, before);
      const stop = (reason) => fail(reason, packet, preview, clicks);
      if (preview.forbiddenHit) return stop('forbidden-resource-or-panel');
      if (!preview.identity) return stop('target-not-visible');
      if (!preview.panelVerified && !preview.selection) return stop('wrong-quantity-panel');
      if (spec.quantitySource === 'remaining' && before.remaining === 0 && preview.remaining === 0) {
        return stop('no-tastings-remaining');
      }
      if (preview.insufficient && !(spec.minimumPoint && preview.delta > exactDelta)) return stop('insufficient-materials');
      if (!Number.isInteger(preview.delta)) return stop('preview-delta-unreadable');
      if (prev && !preview.selection && !prev.selection) {
        const distance = Math.abs(preview.delta - exactDelta);
        const reduced = distance < Math.abs(prev.delta - exactDelta);
        const selecting = spec.materialSelection && preview.delta === prev.delta
          && preview.material?.required === prev.material?.required + 1;
        if (!reduced && !selecting) return stop('stepper-no-progress');
      }
      if (preview.delta === exactDelta && !preview.selection) {
        if (!preview.materialsSufficient) return stop('material-evidence-missing');
        return { ok: true, packet, preview, clicks };
      }
      if (clicks === limit) return stop('stepper-max-clicks-exceeded');
      const point = preview.selection && preview.delta === exactDelta
        ? locateButton(packet, preview.panel, { patterns: ['^完成选择$|^确认选择$'] })
        : this.adjustment(packet, spec, preview, exactDelta);
      if (!point) return stop('adjustment-not-verified');
      if (dryRun || isReadOnly()) return { ...stop('would-adjust-quantity'), plannedPoint: point };
      await trace?.recordFrame?.('quantity-adjust', packet, { clicks, delta: preview.delta, point, scene: 'game' });
      prev = preview;
      packet = await tapAndRead(this, packet, point, spec.stepSettleMs ?? 300);
    }
    return fail('invalid-stepper-limit', packet);
  }
}
