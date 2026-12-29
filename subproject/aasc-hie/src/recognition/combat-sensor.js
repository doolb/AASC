import { resolveRoiRect } from './vision-pipeline.js';

/**
 * 无需 OCR 的顶部白色提示文本带几何签名检测（如“离目标太远”）。
 * 通过白色像素包围盒的宽高比、填充比和左右覆盖范围快速判定。
 */
export const matchWhiteTextBandGeometry = (packet, config) => {
  if (!config?.roi) return false;
  const rect = resolveRoiRect(config.roi, packet);
  const threshold = Number(config.whiteThreshold ?? 185);
  let minX = rect.width;
  let minY = rect.height;
  let maxX = -1;
  let maxY = -1;
  let whiteCount = 0;

  for (let dy = 0; dy < rect.height; dy += 1) {
    const y = rect.y + dy;
    for (let dx = 0; dx < rect.width; dx += 1) {
      const i = (y * packet.width + (rect.x + dx)) * 4;
      if (packet.image.data[i] >= threshold
        && packet.image.data[i + 1] >= threshold
        && packet.image.data[i + 2] >= threshold) {
        whiteCount += 1;
        if (dx < minX) minX = dx;
        if (dy < minY) minY = dy;
        if (dx > maxX) maxX = dx;
        if (dy > maxY) maxY = dy;
      }
    }
  }
  if (maxX < minX || maxY < minY) return false;

  const widthRatio = (maxX - minX + 1) / rect.width;
  const heightRatio = (maxY - minY + 1) / rect.height;
  const fillRatio = whiteCount / (rect.width * rect.height);
  const [minW, maxW] = config.widthRatioRange ?? [0.75, 1.0];
  const [minH, maxH] = config.heightRatioRange ?? [0.45, 0.98];
  const [minFill, maxFill] = config.fillRatioRange ?? [0.10, 0.45];
  return widthRatio >= minW && widthRatio <= maxW
    && heightRatio >= minH && heightRatio <= maxH
    && fillRatio >= minFill && fillRatio <= maxFill;
};

/**
 * 通用纯 JS 战斗 HUD 感知器（基于 VisionPipeline）。
 * 支持多段技力条浮点探测、敌方血条检测、锁敌金圈颜色占比、主控槽位、终结技/连携就绪、
 * 离目标太远几何检测及结算页识别，单帧计算开销控制在毫秒级。
 */
export class CombatSensor {
  constructor(vision) {
    if (!vision) throw new Error('VisionPipeline is required');
    this.vision = vision;
    this.dimCdMode = false;
  }

  /**
   * 分段技力条浮点进度探测（例如终末地 3 格技力：0.0..3.0）。
   * 从右向左检查完整格：满格时仅做 1 次色比判断，否则读取下一格横向填充比例。
   */
  measureSegmentedSkillBar(packet, barConfig) {
    if (!barConfig?.segments?.length) return 0;
    const segments = barConfig.segments;
    const fullThreshold = Number(barConfig.fullRatioThreshold ?? 0.72);
    const partialColor = barConfig.partialColor ?? barConfig.fullColor;

    for (let idx = segments.length - 1; idx >= 0; idx -= 1) {
      const fullStats = this.vision.measureColorRatio(packet, segments[idx], barConfig.fullColor);
      if (fullStats.ratio >= fullThreshold) {
        const whole = idx + 1;
        if (whole === segments.length) return Number(whole);
        const partialStats = this.vision.measureColorRatio(packet, segments[whole], partialColor);
        return Number(Math.min(segments.length, whole + partialStats.horizontalFill).toFixed(3));
      }
    }
    const firstPartial = this.vision.measureColorRatio(packet, segments[0], partialColor);
    return Number(Math.min(1, firstPartial.horizontalFill).toFixed(3));
  }

  /** 检测当前主控角色槽位索引（取主控箭头/高亮色比最高且超阈值的槽位）。 */
  detectCurrentSlot(packet, slotArrowConfig) {
    if (!slotArrowConfig?.slots?.length) return null;
    const minRatio = Number(slotArrowConfig.minRatio ?? 0.12);
    let bestSlot = null;
    let bestRatio = 0;
    slotArrowConfig.slots.forEach((roi, idx) => {
      const stats = this.vision.measureColorRatio(packet, roi, slotArrowConfig.color);
      if (stats.ratio >= minRatio && stats.ratio > bestRatio) {
        bestRatio = stats.ratio;
        bestSlot = idx;
      }
    });
    return bestSlot;
  }

  /** 检测单个技能/连携/终结技按钮是否处于就绪高亮态。 */
  detectReadyGlow(packet, readyConfig) {
    if (!readyConfig?.roi || !readyConfig?.color) return false;
    const minRatio = Number(readyConfig.minRatio ?? 0.18);
    const stats = this.vision.measureColorRatio(packet, readyConfig.roi, readyConfig.color);
    return stats.ratio >= minRatio;
  }

  /** 执行单帧全量低开销战斗 HUD 感知。 */
  async observe(packet, combatProfile = {}) {
    const sensors = combatProfile.sensors ?? {};
    const skillBar = this.measureSegmentedSkillBar(packet, sensors.skillBar);

    const enemyHpCfg = sensors.enemyHp;
    const enemyRects = enemyHpCfg?.roi
      ? this.vision.findColorRectangles(packet, enemyHpCfg.roi, enemyHpCfg.color, {
        minWidth: Math.max(8, Math.round((enemyHpCfg.minWidthNorm ?? 0.025) * packet.width)),
        maxWidth: Math.round((enemyHpCfg.maxWidthNorm ?? 0.25) * packet.width),
        minHeight: Math.max(2, Math.round((enemyHpCfg.minHeightNorm ?? 0.003) * packet.height)),
        maxHeight: Math.max(6, Math.round((enemyHpCfg.maxHeightNorm ?? 0.02) * packet.height)),
      })
      : [];

    const lockCfg = sensors.targetLock;
    const lockStats = lockCfg?.roi
      ? this.vision.measureColorRatio(packet, lockCfg.roi, lockCfg.color)
      : { ratio: 0 };
    const targetLocked = lockCfg ? lockStats.ratio >= Number(lockCfg.minRatio ?? 0.02) : false;

    const currentSlot = this.detectCurrentSlot(packet, sensors.slotArrows);
    const ultsReady = Array.isArray(sensors.ults)
      ? sensors.ults.map((cfg) => this.detectReadyGlow(packet, cfg))
      : [];
    const linkReady = this.detectReadyGlow(packet, sensors.linkSkill);
    const recommendReady = this.detectReadyGlow(packet, sensors.recommendSkill);
    const hudVisible = sensors.hudAnchor
      ? this.detectReadyGlow(packet, sensors.hudAnchor)
      : Boolean(currentSlot !== null || skillBar > 0 || ultsReady.some(Boolean));
    const tooFar = matchWhiteTextBandGeometry(packet, sensors.tooFarBanner);
    const protocolHotStart = Boolean(
      (ultsReady.length > 0 && ultsReady.every(Boolean))
      || (sensors.protocolRetreat && this.detectReadyGlow(packet, sensors.protocolRetreat))
    );

    let settlement = { matched: false };
    if (sensors.settlementOcr?.roi && this.vision.ocrClient) {
      const settlementColorHit = !sensors.settlementOcr.triggerColor
        || this.detectReadyGlow(packet, sensors.settlementOcr.triggerColor);
      if (settlementColorHit) {
        const spec = sensors.settlementOcr;
        // 敌方证据消失时按当前画面重新读结算区，避免压缩帧的旧缓存掩盖结算变化。
        const checkResult = combatProfile.requireTargetEvidence === true && !enemyRects.length && !targetLocked;
        const ocr = await this.vision.readRoiOcr(packet, spec.roi, {
          shortSide: 320, minScore: .85, bypassCache: checkResult,
        });
        // 识别到结果页必须停止输入。失败与成功同时出现时，不能据此认定通关。
        const matches = (patterns) => patterns?.some((p) => new RegExp(p).test(ocr.text)) ?? false;
        const failed = matches(spec.failurePatterns);
        const success = matches(spec.patterns);
        const matched = failed || success || matches(spec.summaryPatterns);
        const outcome = failed === success ? 'uncertain' : failed ? 'failed' : 'completed';
        settlement = { matched, outcome: matched ? outcome : undefined, text: ocr.text, boxes: ocr.boxes };
      }
    }

    return {
      frameSeq: packet.frameSeq,
      capturedAt: packet.capturedAt,
      skillBar,
      enemyPresent: enemyRects.length > 0,
      enemyRects,
      targetLocked,
      lockRatio: Number(lockStats.ratio.toFixed(4)),
      currentSlot,
      ultsReady,
      linkReady,
      recommendReady,
      hudVisible,
      tooFar,
      protocolHotStart,
      settlement,
    };
  }
}
