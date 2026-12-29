import { guardDriver, isReadOnly, withInputMode } from '../execution/input-guard.js';
import { containsEntityName, parseLevelPair } from './entity-locator.js';
import { QuantityController, readResource } from './quantity-controller.js';
import { DailyJournal } from './daily-journal.js';
import { locateButton, readArea, tapAndRead, unsafeScreen } from './daily-vision.js';

export const parseFirstInteger = (text) => {
  const match = String(text ?? '').replace(/,/g, '').match(/\d+/);
  return match ? Number(match[0]) : null;
};
const blocked = (reason) => ({ status: 'blocked', reason });
const uncertain = (reason) => ({ status: 'uncertain', reason });
const skip = (reason) => ({ status: 'skipped', reason });
const plan = (reason, point) => ({ status: 'dry-run', reason, plannedPoint: point });
const parseAmount = (text, name) => {
  const amount = String(text).replace(/,/g, '').match(new RegExp('(?:' + name + ')\\s*[:：]?\\s*(\\d+)'));
  return amount ? Number(amount[1]) : null;
};

function queueMatches(text, count, capacity) {
  const pairs = [...text.matchAll(/(?<!\d)(\d+)\s*\/\s*(\d+)(?!\d)/g)];
  return pairs.length === 1 && Number(pairs[0][1]) === count && Number(pairs[0][2]) === capacity;
}

function checkBaseline(spec, before, exactDelta) {
  if (spec.valueMode === 'level' && (before.atCap || (before.levelCap && before.level >= before.levelCap))) {
    return skip('already-at-level-cap');
  }
  if (spec.valueMode === 'level' && (!Number.isSafeInteger(before.level) || before.level < 1 || !before.name
    || !before.nameMatched || before.ownerMatched === false)) return blocked('unverified-level-or-owner');
  if (spec.valueMode === 'level' && exactDelta !== 1) return blocked('single-level-only');
  if (!Number.isSafeInteger(exactDelta) || exactDelta !== (spec.exactDelta ?? 1)) return blocked('constraint-mismatch');
  if (spec.product && before.name !== spec.product) return blocked('wrong-product');
  if (spec.valueMode === 'hours' && !before.name) return blocked('missing-commission-or-shop');
  return null;
}

function determineCommitPoint(packet, spec, preview) {
  if (spec.locateConfirm) {
    return locateButton(packet, preview.panel, { patterns: spec.confirmPatterns, roi: spec.confirmRoi ?? [.3, .65, 1, 1] });
  }
  const point = spec.confirmPoint;
  if (!point || !spec.confirmPatterns) return null;
  const roi = [Math.max(0, point.x - .12), Math.max(0, point.y - .085), Math.min(1, point.x + .12), Math.min(1, point.y + .085)];
  return locateButton(packet, preview.panel, { patterns: spec.confirmPatterns, roi });
}

/** 一次性操作的所有入口共用同一套基线、预览、持久占位和结果校验。 */
export class SafeIncrementExecutor {
  constructor(options = {}) {
    if (!options.vision || !options.driver) throw new Error('vision and driver are required');
    this.vision = options.vision;
    this.driver = guardDriver(options.driver);
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.quantity = new QuantityController(options);
    this.journal = options.journal ?? (options.journalDir ? new DailyJournal({ root: options.journalDir, now: this.now }) : null);
  }

  async readPreview(...args) { return this.quantity.readPreview(...args); }
  async calibrateStepper(...args) { return this.quantity.calibrate(...args); }

  async execute(profile, before = {}, guard = {}, trace) {
    return withInputMode(guard.dryRun, () => this.run(profile, before, guard, trace));
  }

  async run(profile, before, guard, trace) {
    const operation = guard.operation ?? 'level_up';
    const spec = profile.increments?.[operation];
    if (!spec) return blocked('missing-increment-spec:' + operation);
    const exactDelta = guard.exactDelta ?? spec.exactDelta ?? 1;
    const invalid = checkBaseline(spec, before, exactDelta);
    if (invalid) return invalid;
    const dryRun = isReadOnly();
    const target = spec.valueMode === 'level' || operation === 'dig_commission'
      ? before.name : spec.product ?? operation;
    const journalOperation = spec.valueMode === 'level' ? 'level_' + (before.entityType ?? 'entity') : operation;
    let baseTicket;
    let ticket;
    if (!dryRun) {
      if (!this.journal) return blocked('journal-required');
      try {
        baseTicket = this.journal.ticket(profile, guard.context, journalOperation, target);
      } catch (error) { return blocked(error.message); }
      const slot = operation === 'mia_kitchen' && spec.refillHours
        ? await this.journal.tastingSlot(baseTicket, profile, before, spec.refillHours)
        : { ticket: baseTicket, previous: await this.journal.lookup(baseTicket) };
      ticket = slot.ticket;
      if (slot.previous) return this.recheck(slot.previous, ticket, spec, operation, before, exactDelta, trace);
    }

    let packet = guard.detailPacket ?? await this.vision.captureFresh();
    if (packet.anomaly !== 'none') return blocked('invalid-entry-frame');
    if (spec.entryPoint || spec.entryPatterns) {
      if (dryRun && spec.entryPoint) return plan('would-open-panel', spec.entryPoint);
      const entry = await readArea(this.vision, packet);
      if (!containsEntityName(entry.text, before.name) || unsafeScreen.test(entry.text) || before.frameSeq !== packet.frameSeq) {
        return blocked('entry-identity-unverified');
      }
      const button = spec.entryPoint ?? locateButton(packet, entry, { patterns: spec.entryPatterns });
      if (!button) return blocked('entry-button-unverified');
      if (dryRun) return plan('would-open-panel', button);
      packet = await tapAndRead(this, packet, button, spec.settleMs);
    }
    const calibrated = await this.calibrateStepper(packet, spec, before, { exactDelta, dryRun }, trace);
    const { preview, packet: ready, reason } = calibrated;
    const point = calibrated.ok ? determineCommitPoint(ready, spec, preview) : null;
    await trace?.recordFrame?.(calibrated.ok ? 'increment-before-commit' : 'increment-calibrate-blocked', ready, {
      scene: preview?.identity && preview?.panelVerified && !preview?.forbiddenHit ? 'game' : 'unknown',
      operation, point, reason, roi: spec.previewValueRoi, delta: preview?.delta, clicks: calibrated.clicks,
    });
    if (!calibrated.ok) {
      if (calibrated.plannedPoint) return plan(reason, calibrated.plannedPoint);
      if (['insufficient-materials', 'no-tastings-remaining'].includes(reason)) return skip(reason);
      return blocked(reason);
    }
    if (['proxy_battle', 'quick_challenge'].includes(operation)
      && (!Number.isSafeInteger(before.balance) || before.balance !== preview.material.held)) return blocked('balance-mismatch');
    if (spec.quantitySource === 'remaining' && before.remaining !== preview.remaining) return blocked('remaining-mismatch');
    if (spec.successPattern && new RegExp(spec.successPattern).test(preview.panel.text)) return blocked('stale-success-panel');
    if (operation === 'dig_commission' && (!Number.isInteger(before.queueCount) || before.queueCount < 0
      || !Number.isInteger(before.queueCapacity) || before.queueCount >= before.queueCapacity
      || !queueMatches(preview.panel.text, before.queueCount, before.queueCapacity))) return blocked('queue-unverified');
    if (!point) return blocked('confirm-not-verified');
    if (dryRun) return { ...plan('ready-to-commit', point), preview, plannedCommitPoint: point };
    // 不允许在预览与提交之间跨日或更换账号。只有竞争的获胜者可提交。
    try {
      const current = guard.revalidate ? await guard.revalidate() : guard.context;
      if (this.journal.ticket(profile, current, journalOperation, target).key !== baseTicket.key) return blocked('context-changed');
    } catch { return blocked('context-recheck-failed'); }
    const baseline = { ...before, amount: preview.material?.required };
    const state = await this.journal.reserve(ticket, baseline);
    if (!state) return uncertain('concurrent-or-existing-commit');
    let result;
    try {
      const afterPacket = await this.commit(ready, point, spec, preview);
      result = await this.verifyFrame(operation, baseline, afterPacket, exactDelta, spec, trace);
    } catch {
      result = uncertain('post-commit-interrupted');
    }
    await this.journal.finish(ticket, state, result.status);
    return { ...result, before, preview };
  }

  async commit(packet, point, spec, preview) {
    const next = await tapAndRead(this, packet, point, spec.resultSettleMs ?? 800);
    const confirmation = spec.secondaryConfirm;
    if (!confirmation) return next;
    // 送货单独确认，金额必须与预览一致。不得把营收报告当作送货确认。
    const popup = await readArea(this.vision, next);
    const button = locateButton(next, popup, confirmation);
    const actual = readResource(popup.text, spec.cost.materialPattern);
    if (!button || /营收报告|付费|购买|环石|充值|不足/.test(popup.text)
      || !actual || actual.required !== preview.material.required || actual.held < actual.required) {
      throw new Error('delivery-unverified');
    }
    return tapAndRead(this, next, button, spec.resultSettleMs);
  }

  async recheck(previous, ticket, spec, operation, current, delta, trace) {
    if (!previous.before) return uncertain('incomplete-journal-entry');
    const packet = await this.vision.captureFresh();
    if (packet.anomaly !== 'none') return uncertain('recheck-unavailable');
    const baseline = { ...previous.before, name: current.name };
    const result = await this.verifyFrame(operation, baseline, packet, delta, spec, trace);
    if (result.status !== 'completed') return uncertain('prior-submission-unverified');
    await this.journal.finish(ticket, previous, 'completed');
    return { ...result, status: 'already-completed', reason: 'prior-submission-verified' };
  }

  async verifyFrame(operation, before, packet, exactDelta, spec, trace) {
    const result = await readArea(this.vision, packet, spec.resultVerifyRoi, 384);
    const full = await readArea(this.vision, packet, undefined, 720);
    const parsed = parseLevelPair(result.text);
    const after = {
      value: spec.valueMode === 'level' ? parsed.current : parseFirstInteger(result.text),
      cap: parsed.cap, rawText: result.text, panelText: full.text, frameSeq: packet.frameSeq,
    };
    const verified = !unsafeScreen.test(full.text) && this.verifyOutcome(operation, before, after, exactDelta, spec);
    await trace?.recordFrame?.('increment-after-commit', packet, {
      scene: verified ? 'game' : 'unknown', verified, roi: spec.resultVerifyRoi, value: after.value,
    });
    if (!verified) return { ...uncertain('post-commit-value-unconfirmed'), after };
    return { status: 'completed', reason: 'outcome-verified', after };
  }

  verifyOutcome(operation, before, after, delta, spec) {
    const text = after.panelText ?? after.rawText ?? '';
    if (spec.valueMode === 'level') {
      return Number.isInteger(before.level) && delta === 1 && after.value === before.level + 1
        && !(before.levelCap && after.cap && before.levelCap !== after.cap)
        && containsEntityName(text, before.name) && !/预览|→|->|确认升级|确认强化/.test(text);
    }
    if (operation === 'craft') {
      const quantity = spec.yieldPerUnit * delta;
      const stock = parseAmount(text, spec.product + '\\s*(?:库存|持有)');
      const gained = parseAmount(text, spec.product + '\\s*[x×]');
      return (Number.isInteger(before.stock) && stock === before.stock + quantity)
        || (/制作成功/.test(text) && gained === quantity);
    }
    if (operation === 'mia_kitchen') return parseAmount(after.rawText, '剩余(?:次数)?|可品尝') === before.remaining - 1;
    if (!spec.successPattern || !new RegExp(spec.successPattern).test(after.rawText)) return false;
    const checks = {
      proxy_battle: () => parseAmount(text, '活力') === before.balance - before.amount,
      quick_challenge: () => parseAmount(text, '能量|体力') === before.balance - before.amount,
      dig_commission: () => containsEntityName(text, before.name) && queueMatches(text, before.queueCount + 1, before.queueCapacity),
      restock: () => /补货成功/.test(text) && /(?:倒计时|剩余|库存|补货).*?\d{1,2}:\d{2}:\d{2}/.test(text),
    };
    return checks[operation]?.() ?? false;
  }
}
