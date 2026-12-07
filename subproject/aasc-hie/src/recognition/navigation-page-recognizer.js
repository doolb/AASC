import { OpenCvImageMatcher } from './image-matcher.js';

/** 将导航包已有页面标记转为中层观察；仅报告识别证据，不执行流程或确认领奖。 */
export class NavigationPageRecognizer {
  constructor({ navigationPackage, matcher = new OpenCvImageMatcher(), minMargin = 0.03, now = Date.now } = {}) {
    if (!Array.isArray(navigationPackage?.states)) throw new Error('navigationPackage.states is required');
    if (!Number.isFinite(minMargin) || minMargin <= 0 || minMargin > 1) throw new Error('minMargin must be in (0, 1]');
    this.package = navigationPackage;
    this.matcher = matcher;
    this.minMargin = minMargin;
    this.now = now;
    this.assets = new Map((navigationPackage.assets ?? []).map((asset) => [asset.id, asset]));
  }

  /** 同一帧相同素材/阈值只匹配一次，复用匹配器的帧解码与模板缓存。 */
  async match(buffer, markers) {
    const unique = new Map();
    for (const marker of markers) {
      const asset = this.assets.get(marker.assetId);
      if (!asset || asset.disabled || asset.id.endsWith('.disabled')) continue;
      const threshold = marker.threshold ?? 0.8;
      if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) throw new Error('invalid marker threshold');
      const key = JSON.stringify([marker.assetId, threshold]);
      unique.set(key, { buffer: Buffer.from(asset.dataBase64, 'base64'), threshold });
    }
    const entries = [...unique.entries()];
    if (!entries.length) return new Map();
    try {
      const results = await this.matcher.matchAll(buffer, entries.map(([, template]) => template));
      return new Map(entries.map(([key], index) => [key, results[index]]));
    } catch (error) {
      throw new Error('navigation page matching failed', { cause: error });
    }
  }

  async observe(frameValue, { includeMarkerBounds = false } = {}) {
    const frame = Buffer.isBuffer(frameValue) || frameValue instanceof Uint8Array
      ? { buffer: Buffer.from(frameValue) } : frameValue;
    if (!frame?.buffer) throw new Error('frame.buffer is required');
    const states = this.package.states.filter((state) => state.markers?.length);
    const results = await this.match(frame.buffer, states.flatMap((state) => state.markers));
    const lookup = (map, marker) => map.get(JSON.stringify([marker.assetId, marker.threshold ?? 0.8]));
    const candidates = states.flatMap((state) => {
      const hits = state.markers.map((marker) => lookup(results, marker));
      if (hits.some((hit) => !hit?.matched || !Number.isFinite(hit.score))) return [];
      return [{ id: state.id, confidence: Math.max(0, Math.min(1, ...hits.map((hit) => hit.score))) }];
    }).sort((left, right) => right.confidence - left.confidence);
    const missing = states.flatMap((state) => state.markers)
      .filter((marker) => !this.assets.has(marker.assetId)).map((marker) => `missing-asset:${marker.assetId}`);
    const ambiguous = candidates.length > 1 && candidates[0].confidence - candidates[1].confidence < this.minMargin;
    const winner = ambiguous ? undefined : candidates[0];
    const state = winner && states.find((item) => item.id === winner.id);
    const buttons = [];
    if (state?.matches?.length) {
      const matches = await this.match(frame.buffer, state.matches);
      for (const marker of state.matches) {
        const hit = lookup(matches, marker);
        if (hit?.matched && hit.rect && Number.isFinite(hit.score)) buttons.push({
          id: marker.matchId ?? marker.assetId, bounds: hit.rect, confidence: hit.score,
          gotoFlow: marker.gotoFlow, evidence: 'navigation-template',
        });
      }
    }
    // 调试输出直接引用本帧匹配结果，保留命中的位置和分数。
    const markerBounds = includeMarkerBounds ? states.flatMap((item) => item.markers.flatMap((marker) => {
      const hit = lookup(results, marker);
      return hit?.matched && hit.rect && Number.isFinite(hit.score)
        ? [{ stateId: item.id, assetId: marker.assetId, bounds: hit.rect, confidence: hit.score }]
        : [];
    })) : undefined;
    return {
      observedAt: Number.isFinite(frame.observedAt) ? frame.observedAt : this.now(),
      source: frame.source ?? 'external',
      ui: state ? [{ id: state.topmost ?? state.id, confidence: winner.confidence }] : [],
      topmost: state?.topmost ?? state?.id ?? null,
      confidence: winner?.confidence ?? 0,
      candidates, buttons, values: {}, entities: [],
      ...(includeMarkerBounds ? { markerBounds } : {}),
      unknowns: [...new Set([...missing, ...(!winner ? [ambiguous ? 'ambiguous-page' : 'page-unmatched'] : [])])],
    };
  }

  /** 调用方停止观察时释放匹配器缓存，DXGI/ADB 帧源仍由各自所有者管理。 */
  dispose() { this.matcher.clear?.(); }
}
