import { inspectGift, nearPoint, pendingGift, readActivity } from '../recognition/reward-evidence.js';
import { boxCenter, containsPoint, localizedBox, locateButton, matchesAny, readArea, tapAndRead, unsafeScreen } from './daily-vision.js';
import { guardDriver, isReadOnly } from '../execution/input-guard.js';
import { computeDHash, cropRgbaRegion, resolveRoiRect } from '../recognition/vision-pipeline.js';

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const recognizedPage = (text, spec) => !unsafeScreen.test(text)
  && (!spec.pagePatterns || matchesAny(text, spec.pagePatterns));

/** 默认领奖安全黑名单（命中即拦截点击，严防误买月卡/解锁高级/补签/删邮件/分解）。 */
export const DEFAULT_REWARD_FORBIDDEN_PATTERNS = [
  /购买/,
  /解锁高级/,
  /充值/,
  /补签/,
  /删除/,
  /一键分解/,
  /确认支付/,
  /月卡/,
  /会员/,
  /付费/,
];

/** 默认显式可领按钮白名单（不把普通红点当成可领）。 */
export const DEFAULT_REWARD_CLAIM_PATTERNS = [
  /一键领取/,
  /全部领取/,
  /全部收取/,
  /可领取/,
  /^领取$/,
  /领取奖励/,
  /免费领取/,
];

/** 默认奖励到账弹窗文本模式。 */
export const DEFAULT_REWARD_POPUP_PATTERNS = [
  /获得物品/,
  /恭喜获得/,
  /奖励已发放/,
  /领取成功/,
  /获得奖励/,
];

/** 默认已领完/无可领终态文本模式。 */
export const DEFAULT_ALREADY_CLAIMED_PATTERNS = [
  /已领取/,
  /已签/,
  /已勾选/,
  /暂无附件/,
  /暂无可领取/,
  /没有可领取/,
  /已全部领取/,
  /发放完毕/,
];

/** 将字符串或正则数组统一编译为正则数组。 */
export const compilePatterns = (list = []) => list.map((item) => (
  item instanceof RegExp ? item : new RegExp(String(item))
));

/** 判断文本是否命中任一正则，返回命中的 pattern 源码。 */
export const matchFirstPattern = (text, patterns) => {
  const value = String(text ?? '').trim();
  if (!value) return null;
  const hit = patterns.find((pattern) => pattern.test(value));
  return hit ? hit.source : null;
};

/** 计算 OCR 边界框的中心像素点。 */
const centerOfBounds = (bounds) => ({
  x: Math.round(bounds.x + bounds.width / 2),
  y: Math.round(bounds.y + bounds.height / 2),
});

/** 依据状态优先级汇总多个领奖模块的整体状态。 */
const aggregateModuleStatuses = (results) => {
  if (results.some((r) => r.status === 'uncertain')) return 'uncertain';
  if (results.some((r) => r.status === 'handoff-ai')) return 'handoff-ai';
  if (!results.length) return 'nothing-to-claim';
  if (results.some((item) => item.status === 'aborted')) return 'aborted';
  if (results.some((item) => item.status === 'blocked')) return 'blocked';
  if (results.some((item) => item.status === 'dry-run')) return 'dry-run';
  if (results.some((item) => item.status === 'completed')) return 'completed';
  if (results.every((item) => item.status === 'already-claimed')) return 'already-claimed';
  return 'nothing-to-claim';
};

/**
 * 通用领奖循环执行器（签到/邮件/日常周常/活跃度宝箱/通行证免费档/活动赠礼）。
 * 核心安全策略：
 * 1. 严格黑名单屏蔽付费/删除/补签等危险按钮；
 * 2. 仅点击显式 OCR 白名单或已点亮宝箱，绝不把普通红点当可领；
 * 3. 每次只点 1 个目标，点后强制等待新鲜帧以应对列表重排与一键批领；
 * 4. 默认 dryRun=true，全过程支持脱敏截图留证与终态核验。
 */
export class RewardClaimExecutor {
  constructor(options = {}) {
    if (!options.vision) throw new Error('VisionPipeline is required');
    if (!options.driver) throw new Error('tap/scroll driver is required');
    this.vision = options.vision;
    this.driver = guardDriver(options.driver);
    this.now = options.now ?? (() => Date.now());
    this.sleep = options.sleep ?? defaultSleep;
  }

  /** 检测奖励到账弹窗（仅读取配置或默认弹窗区域）。 */
  async detectRewardPopup(packet, spec) {
    const popupSpec = spec.popup ?? {};
    const popupRoi = popupSpec.roi ?? [0.15, 0.15, 0.85, 0.85];
    const patterns = compilePatterns(popupSpec.patterns ?? DEFAULT_REWARD_POPUP_PATTERNS);
    const ocr = await this.vision.readRoiOcr(packet, popupRoi, {
      shortSide: Number(popupSpec.shortSide ?? 384), bypassCache: true,
    });
    const matchedPattern = matchFirstPattern(ocr.text, patterns);
    if (!matchedPattern) return { visible: false };

    const dismissPoint = popupSpec.dismissPoint ?? { x: 0.5, y: 0.88, normalized: true };
    return {
      visible: true,
      text: ocr.text,
      matchedPattern,
      dismissPoint,
    };
  }

  /** 在当前画面中识别安全可领取目标，同时显式收集被黑名单拦截的危险目标。 */
  async findClaimableTargets(packet, spec) {
    const forbiddenPatterns = [
      ...DEFAULT_REWARD_FORBIDDEN_PATTERNS,
      ...compilePatterns(spec.forbiddenPatterns ?? []),
    ];
    const claimPatterns = compilePatterns(spec.claimPatterns ?? DEFAULT_REWARD_CLAIM_PATTERNS);
    const claimRoi = spec.claimAreaRoi ?? [0.05, 0.12, 0.95, 0.92];

    const ocr = await this.vision.readRoiOcr(packet, claimRoi, {
      shortSide: Number(spec.ocrShortSide ?? 640),
      minScore: Number(spec.minOcrScore ?? 0.82), bypassCache: true,
    });

    const safeTargets = [];
    const rejectedTargets = [];

    for (const box of ocr.boxes) {
      const label = String(box.text ?? '').trim();
      if (!label || !localizedBox(box, packet, spec.minOcrScore ?? .82)) continue;
      const forbiddenHit = matchFirstPattern(label, forbiddenPatterns);
      if (forbiddenHit) {
        rejectedTargets.push({
          source: 'ocr',
          label,
          reason: `forbidden:${forbiddenHit}`,
          point: centerOfBounds(box.bounds),
        });
        continue;
      }
      if (/已领|未达|未完成|未解锁|不可领|暂无|已签|补签/.test(label)) continue;
      if (box.bounds.width > packet.width * .7 || !containsPoint(claimRoi, boxCenter(box), packet)) continue;
      // 单格有专用颜色、活跃度和只观察规则时，通用“领取”文字不能绕过它们。
      if (spec.glowTargets?.some((g) => containsPoint(g.roi, boxCenter(box), packet))) continue;
      const card = spec.cardPatterns && containsPoint(spec.cardAreaRoi, boxCenter(box), packet)
        && matchesAny(label, spec.cardPatterns);
      const claimHit = matchFirstPattern(label, claimPatterns) ?? (card ? 'card' : null);
      if (spec.freeOnly && !/免费|基础档|常规补给/.test(label)) {
        const free = ocr.boxes.some((b) => localizedBox(b, packet) && /免费|基础档|常规补给/.test(b.text)
          && !/付费|购买|解锁|高级/.test(b.text)
          && Math.abs(boxCenter(b).x - boxCenter(box).x) < .22 * packet.width
          && Math.abs(boxCenter(b).y - boxCenter(box).y) < .035 * packet.height);
        if (!free) continue;
      }
      if (claimHit) {
        safeTargets.push({
          source: 'ocr',
          label,
          matchedPattern: claimHit, score: box.score, card: Boolean(card),
          anchored: spec.anchors?.some((a) => containsPoint(a.roi, boxCenter(box), packet)) ?? false,
          gift: spec.giftColumnRoi && containsPoint(spec.giftColumnRoi, boxCenter(box), packet),
          point: centerOfBounds(box.bounds),
          bounds: box.bounds,
        });
      }
    }

    const activity = spec.activityRoi ? readActivity((await readArea(this.vision, packet, spec.activityRoi)).text) : null;
    const gifts = (spec.glowTargets ?? []).map((g) => inspectGift(this.vision, packet, g, activity));
    for (const item of gifts) {
      if (!pendingGift(item) || matchFirstPattern(item.label, forbiddenPatterns)) continue;
      if (rejectedTargets.some((bad) => nearPoint(item.point, bad.point, packet))) continue;
      safeTargets.push(item);
    }
    safeTargets.sort((a, b) => Number(b.anchored ?? false) - Number(a.anchored ?? false));
    return { safeTargets, rejectedTargets, ocrText: ocr.text, boxes: ocr.boxes, gifts, activity };
  }

  /** 读取模块终态核验摘要（如活跃度分值、已领取/暂无附件等文本证据）。 */
  async readFinalSummary(packet, spec) {
    const summaryRoi = spec.summaryRoi ?? spec.claimAreaRoi ?? [0.05, 0.10, 0.95, 0.90];
    const ocr = await this.vision.readRoiOcr(packet, summaryRoi, {
      shortSide: Number(spec.ocrShortSide ?? 512),
      bypassCache: true,
    });
    const alreadyPatterns = compilePatterns(spec.alreadyClaimedPatterns ?? DEFAULT_ALREADY_CLAIMED_PATTERNS);
    const alreadyClaimedHit = matchFirstPattern(ocr.text, alreadyPatterns);
    const progressMatch = ocr.text.match(/(\d{1,4})\s*\/\s*(\d{1,4})/);
    return {
      text: ocr.text,
      alreadyClaimed: Boolean(alreadyClaimedHit),
      alreadyClaimedPattern: alreadyClaimedHit,
      progress: progressMatch ? { current: Number(progressMatch[1]), target: Number(progressMatch[2]) } : null,
      frameSeq: packet.frameSeq,
      capturedAt: packet.capturedAt,
    };
  }

  /** 尝试翻到下一标签页或向下滚动，并利用视口 dHash 判底防死循环。 */
  async tryAdvanceSection(packet, spec, state, dryRun) {
    if (dryRun) return { moved: false, reason: 'dry-run-no-scroll' };

    if (Array.isArray(spec.tabs) && state.tabIndex + 1 < spec.tabs.length) {
      const nextIndex = state.tabIndex + 1;
      const tab = spec.tabs[nextIndex];
      const ocr = await readArea(this.vision, packet);
      const target = locateButton(packet, ocr, { patterns: ['^' + tab.label + '$'] });
      if (!target || Math.abs(target.x / packet.width - tab.point.x) > .12
        || Math.abs(target.y / packet.height - tab.point.y) > .10) return { moved: false, reason: 'missing-tab' };
      await this.driver.tapPoint(target, packet);
      return { moved: true, kind: 'tab', nextTabIndex: nextIndex };
    }

    if (spec.scrollStep && spec.viewportRoi) {
      const rect = resolveRoiRect(spec.viewportRoi, packet);
      const signature = computeDHash(cropRgbaRegion(packet.image, rect));
      const identicalEndThreshold = Math.max(1, Number(spec.identicalEndThreshold ?? 2));
      if (signature === state.prevViewportHash) {
        state.unchangedScrolls += 1;
        if (state.unchangedScrolls >= identicalEndThreshold) {
          return { moved: false, reason: 'reached-end' };
        }
      } else {
        state.unchangedScrolls = 0;
        state.prevViewportHash = signature;
      }
      if (state.scrollCount >= Number(spec.maxScrolls ?? 6)) {
        return { moved: false, reason: 'max-scrolls-reached' };
      }
      await this.driver.scrollStep(spec.scrollStep, packet);
      state.scrollCount += 1;
      return { moved: true, kind: 'scroll', nextTabIndex: state.tabIndex };
    }

    return { moved: false, reason: 'not-traversable' };
  }


  async openModule(packet, spec, dryRun) {
    const onPage = (ocr) => !spec.pagePatterns || matchesAny(ocr.text, spec.pagePatterns);
    let page = await readArea(this.vision, packet);
    if (unsafeScreen.test(page.text)) return { reason: 'unsafe-reward-page' };
    if (onPage(page)) return { packet };
    const steps = spec.entrySteps ?? (spec.entryPoint ? [{ patterns: spec.entryPatterns, point: spec.entryPoint }] : []);
    for (const step of steps) {
      const point = locateButton(packet, page, step);
      if (!point) return { reason: 'reward-entry-unverified' };
      if (step.point && (Math.abs(point.x / packet.width - step.point.x) > .1
        || Math.abs(point.y / packet.height - step.point.y) > .08)) return { reason: 'entry-position-drift' };
      if (dryRun) return { plan: point };
      packet = await tapAndRead(this, packet, point, spec.settleMs);
      page = await readArea(this.vision, packet);
      if (unsafeScreen.test(page.text)) return { reason: 'unsafe-reward-page' };
    }
    return onPage(page) ? { packet } : { reason: 'unrecognized-reward-page' };
  }

  /** 只用本次操作之后出现的证据确认，弹窗关闭、已有勾选和坐标消失都不单独计奖。 */
  async confirmClaim(packet, target, scan, spec, trace) {
    const fresh = await tapAndRead(this, packet, target.point, spec.settleMs);
    const screen = await readArea(this.vision, fresh);
    if (unsafeScreen.test(screen.text)) return { verified: false, packet: fresh };
    const popup = await this.detectRewardPopup(fresh, spec);
    if (popup.visible) {
      if (unsafeScreen.test(popup.text) || matchFirstPattern(popup.text, DEFAULT_REWARD_FORBIDDEN_PATTERNS)) {
        return { verified: false, packet: fresh };
      }
      await trace?.recordFrame?.('reward-popup', fresh, { scene: 'game', state: 'popup' });
      const next = await tapAndRead(this, fresh, popup.dismissPoint, spec.settleMs);
      const persistent = await this.detectRewardPopup(next, spec);
      if (persistent.visible || !recognizedPage((await readArea(this.vision, next)).text, spec)) {
        return { verified: false, packet: next };
      }
      if (target.source !== 'glow') {
        const after = await this.findClaimableTargets(next, spec);
        const unchanged = after.safeTargets.some((b) => b.label === target.label && nearPoint(b.point, target.point, next))
          && scan.ocrText === after.ocrText;
        return { verified: !unchanged, evidence: 'popup', packet: next };
      }
      return this.checkGift(next, target, spec);
    }
    if (!recognizedPage(screen.text, spec)) return { verified: false, packet: fresh };
    if (target.source === 'glow') return this.checkGift(fresh, target, spec);
    const current = await this.findClaimableTargets(fresh, spec);
    const sameButton = current.safeTargets.some((button) => nearPoint(button.point, target.point, fresh));
    const wasClaimed = (snapshot) => snapshot.boxes.some((box) => localizedBox(box, fresh) && /已领|已签|已勾选/.test(box.text)
      && nearPoint(boxCenter(box), target.point, fresh));
    const changed = wasClaimed(current) && !wasClaimed(scan);
    const all = /已全部领取|附件已领|暂无附件|暂无可领取/;
    const batch = all.test(current.ocrText) && !all.test(scan.ocrText) && current.safeTargets.length === 0;
    const verified = !sameButton && (changed || batch) && !unsafeScreen.test(current.ocrText);
    return { verified, evidence: 'state-change', packet: fresh };
  }

  async checkGift(packet, target, spec) {
    const current = await this.findClaimableTargets(packet, spec);
    const gift = current.gifts.find((g) => g.id === target.id);
    return { packet, verified: gift?.state === 'claimed', evidence: 'gift-checked' };
  }

  async claimModule(gameProfile, moduleId, options = {}, trace) {
    const spec = gameProfile?.rewardModules?.[moduleId];
    if (!spec) return { status: 'blocked', moduleId, reason: 'missing-reward-module:' + moduleId };
    const dryRun = isReadOnly() || options.dryRun !== false;
    const rounds = options.maxRounds ?? spec.maxRounds ?? 12;
    if (!Number.isSafeInteger(rounds) || rounds < 1) return { status: 'blocked', moduleId, reason: 'invalid-claim-limit' };
    const maxRounds = Math.min(40, rounds);
    const nav = { tabIndex: 0, scrollCount: 0, unchangedScrolls: 0 };
    const report = { moduleId, claimedRecords: [], plannedTargets: [], blockedTargets: [], clickCount: 0, claimedCount: 0 };
    const finish = (status, reason) => ({ ...report, status, reason });
    let packet = await this.vision.captureFresh();
    if (packet.anomaly !== 'none') return finish('aborted', packet.anomaly);
    const entry = await this.openModule(packet, spec, dryRun);
    if (entry.plan) return { ...finish('dry-run', 'would-open-module'), entryPoint: entry.plan };
    if (!entry.packet) {
      await trace?.recordFrame?.('reward-entry', packet, { moduleId, scene: 'unknown', reason: entry.reason });
      return finish('handoff-ai', entry.reason);
    }
    packet = entry.packet;
    let unresolved = false;
    let limit = true;
    const prior = new Set();
    // 上限只约束真实动作。最后一次点击后的页面必须核验一次，且该轮不允许切页或再点。
    for (let round = 1; round <= maxRounds + 1; round += 1) {
      if (packet.anomaly !== 'none') return finish('aborted', packet.anomaly);
      const page = await readArea(this.vision, packet);
      if (!recognizedPage(page.text, spec)) {
        await trace?.recordFrame?.('reward-page', packet, { moduleId, scene: 'unknown', reason: 'reward-page-changed' });
        return finish('handoff-ai', 'reward-page-changed');
      }
      if ((await this.detectRewardPopup(packet, spec)).visible) return finish('uncertain', 'preexisting-popup');
      const scan = await this.findClaimableTargets(packet, spec);
      report.blockedTargets.push(...scan.rejectedTargets);
      report.gifts = scan.gifts;
      const target = scan.safeTargets[0];
      const scene = gameProfile.gameId === 'netease-cloud-ad' ? 'cloud-home' : 'game';
      await trace?.recordFrame?.('reward-scan', packet, {
        moduleId, scene, round, roi: spec.claimAreaRoi, candidates: scan.safeTargets, gifts: scan.gifts, activity: scan.activity,
      });
      if (round > maxRounds && (target || nav.tabIndex + 1 < spec.tabs?.length || spec.scrollStep)) break;
      if (!target) {
        const advanced = await this.tryAdvanceSection(packet, spec, nav, dryRun);
        if (!advanced.moved) {
          limit = false;
          unresolved = advanced.reason === 'missing-tab' || scan.gifts.some((g) =>
            g.state === 'unknown' || (g.observeOnly && g.state === 'claimable'));
          break;
        }
        nav.tabIndex = advanced.nextTabIndex ?? nav.tabIndex;
        const settle = spec.settleMs ?? 500;
        const minCapturedAt = this.now() + settle;
        await this.sleep(settle);
        const fresh = await this.vision.captureFresh({ minCapturedAt });
        if (fresh === packet || (fresh.frameSeq != null && fresh.frameSeq <= packet.frameSeq)
          || (fresh.capturedAt != null && fresh.capturedAt < minCapturedAt)) return finish('uncertain', 'stale-claim-frame');
        packet = fresh;
        continue;
      }
      if (dryRun) {
        report.plannedTargets.push({ round, ...target });
        limit = false;
        break;
      }
      // 相同页面指纹和相同目标不因关闭弹窗重复点击。列表重排后需重新定位。
      const key = [nav.tabIndex, target.id ?? target.label, target.point.x, target.point.y, scan.ocrText].join('/');
      if (prior.has(key)) return finish('uncertain', 'claim-target-unchanged');
      prior.add(key);
      report.clickCount += 1;
      let checked;
      try { checked = await this.confirmClaim(packet, target, scan, spec, trace); }
      catch (error) {
        return finish('uncertain', error.message.startsWith('frame-anomaly:') ? error.message : 'claim-interrupted');
      }
      packet = checked.packet;
      if (!checked.verified) {
        const page = await readArea(this.vision, packet);
        const known = spec.pagePatterns?.length && recognizedPage(page.text, spec);
        await trace?.recordFrame?.('reward-unverified', packet, {
          moduleId, scene: known ? scene : 'unknown', reason: 'claim-unverified', point: target.point, verified: false,
        });
        return finish('uncertain', 'claim-unverified');
      }
      report.claimedRecords.push({ round, kind: 'confirmed', evidence: checked.evidence,
        label: target.label, source: target.source, frameSeq: packet.frameSeq });
      report.claimedCount += 1;
    }
    report.summary = await this.readFinalSummary(packet, spec);
    await trace?.recordFrame?.('reward-final', packet, {
      moduleId, scene: gameProfile.gameId === 'netease-cloud-ad' ? 'cloud-home' : 'game',
      claimedCount: report.claimedCount, blockedCount: report.blockedTargets.length,
    });
    if (report.plannedTargets.length) return finish('dry-run', 'claim-planned');
    if (limit || unresolved) return finish('uncertain', limit ? 'claim-round-limit' : 'unverified-section');
    if (report.claimedCount) return finish('completed', 'claim-confirmed');
    if (report.gifts?.length && report.gifts.every((g) => g.state === 'not-reached')) return finish('not-reached', 'activity-too-low');
    if (report.summary.alreadyClaimed || report.gifts?.some((g) => g.state === 'claimed')) return finish('already-claimed');
    return finish('nothing-to-claim');
  }

  async claimAllModules(gameProfile, moduleIds, options = {}, trace) {
    const ids = moduleIds?.length ? moduleIds : Object.keys(gameProfile?.rewardModules ?? {});
    const results = [];
    for (const moduleId of ids) {
      const result = await this.claimModule(gameProfile, moduleId, options, trace);
      results.push(result);
      if (['aborted', 'blocked', 'handoff-ai', 'uncertain', 'dry-run'].includes(result.status)) break;
    }
    const totals = (key) => results.reduce((sum, item) => sum + (item[key] ?? 0), 0);
    return { status: aggregateModuleStatuses(results), results, claimedCount: totals('claimedCount'), clickCount: totals('clickCount') };
  }
}
