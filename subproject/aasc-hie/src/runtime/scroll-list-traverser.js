import { guardDriver, isReadOnly } from '../execution/input-guard.js';
import { computeDHash, cropRgbaRegion, resolveRoiRect } from '../recognition/vision-pipeline.js';

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 计算滚动视口内容签名（结合视口 dHash 与可见条目稳定键），用于可靠检测到底与无进展。 */
const computeViewportSignature = (packet, viewportRoi, items = []) => {
  const rect = resolveRoiRect(viewportRoi, packet);
  const hash = computeDHash(cropRgbaRegion(packet.image, rect));
  const keys = items.map((item) => item.stableKey ?? item.label ?? '').filter(Boolean).join('|');
  return `${hash}::${keys}`;
};

/**
 * 通用列表 / 网格 / 分页遍历器。
 * 具备去重、自动判底、滚动重叠防遗漏、领奖重排重扫（reset-scan）与异常帧熔断能力。
 */
export class ScrollListTraverser {
  constructor(options = {}) {
    if (!options.vision) throw new Error('VisionPipeline is required');
    if (!options.driver) throw new Error('scroll/tap driver is required');
    this.vision = options.vision;
    this.driver = guardDriver(options.driver);
    this.now = options.now ?? (() => Date.now());
    this.sleep = options.sleep ?? defaultSleep;
  }

  /**
   * 按配置遍历列表/网格/分页。
   * visitor.onBatch(packet, items, newItems, meta) 可返回：
   * - { action: 'continue', nextPagePoint? }
   * - { action: 'stop', payload }
   * - { action: 'reset-scan' }（列表重排后清空已见集合重扫）
   */
  async traverse(config, visitor) {
    if (!config?.viewportRoi || typeof config.itemExtractor !== 'function') {
      throw new Error('traverse config requires viewportRoi and itemExtractor');
    }
    const mode = config.mode ?? 'vertical-list';
    const maxSteps = Math.max(0, Math.min(100, Number(config.maxSteps ?? 12)));
    const settleMs = Math.max(0, Number(config.settleMs ?? 500));
    const identicalEndThreshold = Math.max(1, Number(config.identicalEndThreshold ?? 2));

    const seenKeys = new Set();
    let prevSignature = null;
    let unchangedCount = 0;
    let lastActionAt = 0;
    let steps = 0;
    let resets = 0;

    while (steps <= maxSteps) {
      const minCapturedAt = lastActionAt > 0 ? lastActionAt + settleMs : 0;
      const packet = await this.vision.captureFresh({ minCapturedAt });
      if (packet.anomaly !== 'none') {
        return { status: 'aborted', reason: packet.anomaly, steps, seenCount: seenKeys.size };
      }

      const items = await config.itemExtractor(packet, config.viewportRoi);
      const signature = computeViewportSignature(packet, config.viewportRoi, items);

      const newItems = [];
      for (const item of items) {
        const key = item.stableKey ?? `${item.label ?? ''}:${item.bounds?.x ?? 0},${item.bounds?.y ?? 0}`;
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          newItems.push(item);
        }
      }

      const decision = (await visitor.onBatch(packet, items, newItems, { step: steps, seenCount: seenKeys.size })) ?? { action: 'continue' };
      if (decision.action === 'stop') {
        return { status: 'stopped-by-visitor', payload: decision.payload, steps, seenCount: seenKeys.size };
      }
      if (config.dryRun || isReadOnly()) return { status: 'dry-run', reason: 'current-viewport-only', steps };
      if (decision.action === 'reset-scan') {
        resets += 1;
        if (resets > 12) return { status: 'handoff-ai', reason: 'rescan-limit', steps };
        seenKeys.clear();
        prevSignature = null;
        unchangedCount = 0;
        lastActionAt = this.now();
        if (settleMs > 0) await this.sleep(settleMs);
        continue;
      }

      if (signature === prevSignature) {
        unchangedCount += 1;
        if (unchangedCount >= identicalEndThreshold) {
          return { status: 'reached-end', steps, seenCount: seenKeys.size };
        }
      } else {
        unchangedCount = 0;
        prevSignature = signature;
      }

      if (config.scrollCalibrated === false) return { status: 'handoff-ai', reason: 'scroll-uncalibrated', steps };
      if (steps >= maxSteps) break;

      if (mode === 'paged-tabs') {
        if (!decision.nextPagePoint) {
          return { status: 'reached-end', steps, seenCount: seenKeys.size };
        }
        await this.driver.tapPoint(decision.nextPagePoint, packet);
      } else {
        await this.driver.scrollStep(config.scrollStep ?? {}, packet);
      }
      lastActionAt = this.now();
      steps += 1;
      if (settleMs > 0) await this.sleep(settleMs);
    }

    return { status: 'max-steps-exceeded', steps, seenCount: seenKeys.size };
  }
}
