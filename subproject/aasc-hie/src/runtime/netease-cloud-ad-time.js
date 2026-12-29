import { isReadOnly, withInputMode } from '../execution/input-guard.js';
import { matchesAny, unsafeScreen } from './daily-vision.js';
import { PNG } from 'pngjs';

const APP = 'com.netease.android.cloudgame';
const STORES = new Set(['com.sec.android.app.samsungapps', 'com.sec.android.app.samsungapps.una3']);
const INSTALLERS = new Set(['com.google.android.packageinstaller', 'com.android.packageinstaller', 'com.samsung.android.packageinstaller']);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const decode = (value) => value.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/** 将无障碍节点转换为可点击的文字和边界，不依赖页面固定位置。 */
export function parseUiText(xml) {
  return [...String(xml).matchAll(/<node\b[^>]*>/g)].flatMap(([node]) => {
    const attr = (name) => node.match(new RegExp(`(?:^|\\s)${name}="([^"]*)"`))?.[1] ?? '';
    const text = decode(attr('text') || attr('content-desc'));
    const bounds = attr('bounds').match(/^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$/);
    if (!text || !bounds || attr('enabled') === 'false') return [];
    const [, x1, y1, x2, y2] = bounds.map(Number);
    return x2 > x1 && y2 > y1 ? [{ text, x1, y1, x2, y2, selected: attr('selected') === 'true', source: 'ui' }] : [];
  });
}

const locate = (entries, pattern) => entries.find((item) => pattern.test(item.text));
const amount = (entries) => {
  const joined = entries.map((item) => item.text).join(' ');
  const match = joined.match(/(\d+)\s*[s秒]\s*手游时长/i);
  return match ? Number(match[1]) : null;
};
const minuteBalance = (entries) => {
  const entry = locate(entries, /手游免费时长/);
  if (!entry) return null;
  const candidates = entries.filter((item) => /^\d+\s*分钟$/.test(item.text.replace(/\s/g, '')) && item.x1 < entry.x2 && Math.abs(item.y1 - entry.y1) < 220).sort((a, b) => Math.abs(a.y1 - entry.y1) - Math.abs(b.y1 - entry.y1));
  if (!candidates.length) return null;
  return Number(candidates[0].text.match(/\d+/)[0]);
};

/** 以明确证据区分状态；不将第三方广告文字作为网易到账证明。 */
export function classifyAdScreen(entries, foreground, phase = 'entry', controls = {}, size) {
  const inside = (item, roi) => {
    if (!roi || !size) return false;
    const { x, y } = center(item);
    return x / size.width >= roi[0] && x / size.width <= roi[2] && y / size.height >= roi[1] && y / size.height <= roi[3];
  };
  if (INSTALLERS.has(foreground)) return { state: 'installer', target: locate(entries, /^取消$/) };
  if (STORES.has(foreground)) return { state: 'store' };
  if (foreground !== APP) return { state: 'unknown-package' };
  if (locate(entries, /运行\s*\d{1,2}:\d{2}/) && locate(entries, /^继续玩$/)) return { state: 'game-running' };
  if (entries.some((e) => unsafeScreen.test(e.text))) return { state: 'auth-required' };
  const exhausted = locate(entries, /今日次数已用完/);
  const reward = amount(entries);
  if (locate(entries, /未观看完成|无法获得奖励/) || entries.some((e) => matchesAny(e.text, controls.failedPatterns))) {
    return { state: 'failed' };
  }
  // 仅在网易结果层上出现已识别的插入广告时允许关闭。下方素材按钮无论如何都不作为候选。
  const resultPage = exhausted || (locate(entries, /恭喜你成功抽中/) && reward !== null);
  const overlay = locate(entries, /广告|推广/) && locate(entries, /^[xX×✕]$/);
  if (resultPage && overlay && controls.resultCloseRoi) {
    const close = entries.filter((e) => /^[xX×✕]$/.test(e.text) && inside(e, controls.resultCloseRoi));
    // 同一控件在节点树和 OCR 中各出现一次时合并。不能合并同一来源的两个候选。
    const duplicate = close.length === 2 && new Set(close.map((e) => e.source)).size === 2
      && close.every((e) => ['ui', 'ocr'].includes(e.source))
      && Math.abs(center(close[0]).x - center(close[1]).x) <= size.width * .012
      && Math.abs(center(close[0]).y - center(close[1]).y) <= size.height * .012;
    return { state: 'result-overlay', target: close.length === 1 || duplicate ? close[0] : null };
  }
  if (exhausted) return { state: 'exhausted', reward };
  if (locate(entries, /恭喜你成功抽中/) && reward !== null) return { state: 'reward', reward, target: locate(entries, /继续观看/) };
  if (locate(entries, /奖励已领取|提前获得奖励|已完成浏览\s*\d+\s*秒/)) {
    const exit = entries.find((e) => /跳过|^关闭$|^×$|^✕$/.test(e.text)
      && (e.region === 'ad-bottom' && e.text === '关闭' || controls.rewardSkipRois?.some((roi) => inside(e, roi))
        || (!controls.rewardSkipRois && e.region === 'ad-top')));
    const offset = exit?.text.indexOf('跳过') ?? -1;
    const target = offset > 0 ? { ...exit, x1: exit.x1 + (exit.x2 - exit.x1) * offset / exit.text.length } : exit;
    return { state: 'ad-complete', target };
  }
  if (locate(entries, /确定要退出|确认.*退出/)) return { state: 'exit-prompt', target: locate(entries, /去领取奖励|继续观看/) };
  if (locate(entries, /去浏览\s*\d+\s*秒|去体验\s*\d+\s*秒|更快拿奖/)) return { state: 'browse-prompt', target: locate(entries, /我要加速|我要更快拿奖/) };
  const timer = locate(entries, /奖励将于|秒后发放|(?:\d+\s*)?(?:s|秒)\s*内必得奖励/i);
  if (timer) return { state: 'countdown', seconds: Number(timer.text.match(/\d+/g)?.at(-1) ?? -1) };
  if (phase === 'ad-watching') {
    const close = entries.find((item) => item.region === 'ad-bottom' && /^关闭$/.test(item.text.trim()));
    if (close) return { state: 'ad-close', target: close };
  }
  if (phase === 'refresh-welfare') {
    const target = locate(entries, /^福利$/);
    return target ? { state: 'refresh-welfare', target } : { state: 'unknown' };
  }
  if (phase === 'refresh-mine') {
    const mine = locate(entries, /^我的$/);
    if (mine?.selected || (locate(entries, /手游免费时长/) && minuteBalance(entries) !== null)) return { state: 'refreshed', balance: minuteBalance(entries) };
    return mine ? { state: 'refresh-mine', target: mine } : { state: 'unknown' };
  }
  if (phase === 'entry') {
    const entry = locate(entries, /看视频得时长/);
    if (entry) return { state: 'mine', target: entry, balance: minuteBalance(entries) };
    const mine = locate(entries, /^我的$/);
    if (mine && !mine.selected) return { state: 'navigation', target: mine };
  }
  return { state: 'unknown' };
}

const center = (box) => ({ x: Math.round((box.x1 + box.x2) / 2), y: Math.round((box.y1 + box.y2) / 2) });
const regions = {
  entry: [[0, 0, 1, 0.48], [0, 0.80, 1, 1]],
  'refresh-welfare': [[0, 0, 1, 0.48], [0, 0.80, 1, 1]],
  'refresh-mine': [[0, 0, 1, 0.48], [0, 0.80, 1, 1]],
  ad: [[0, 0, 1, 0.14, 'ad-top'], [0.60, 0.84, 1, 1, 'ad-bottom'], [0.08, 0.14, 0.92, 0.84, 'ad-dialog']],
};
regions['ad-watching'] = regions.ad;

/** 仅在节点无法识别时分区域 OCR，坐标转换回设备原图。 */
export async function recognizeRegions(image, ocr, phase, enough = () => false) {
  const png = PNG.sync.read(image);
  const entries = [];
  for (const [left, top, right, bottom, region] of regions[phase] ?? regions.ad) {
    const x = Math.floor(left * png.width); const y = Math.floor(top * png.height);
    const width = Math.ceil(right * png.width) - x; const height = Math.ceil(bottom * png.height) - y;
    const crop = new PNG({ width, height });
    PNG.bitblt(png, crop, x, y, width, height, 0, 0);
    const result = await ocr.read(PNG.sync.write(crop));
    const scaleX = width / (result.imageWidth || width); const scaleY = height / (result.imageHeight || height);
    for (const box of result.boxes ?? []) {
      if (!box.points?.length || (Number.isFinite(box.score) && box.score < 0.75)) continue;
      const xs = box.points.map((p) => p.x * scaleX + x); const ys = box.points.map((p) => p.y * scaleY + y);
      entries.push({ text: box.text, x1: Math.min(...xs), x2: Math.max(...xs), y1: Math.min(...ys), y2: Math.max(...ys), source: 'ocr', ...(region ? { region } : {}) });
    }
    if (enough(entries)) break;
  }
  return entries;
}

export class NeteaseCloudAdTime {
  constructor({ adb, ocr, profile, dryRun = true, maxRewards = 50, timeoutMs = 600000, sleep = wait, now = Date.now } = {}) {
    if (!adb || !ocr) throw new Error('ADB and OCR clients are required');
    if (!Number.isInteger(maxRewards) || maxRewards < 1 || maxRewards > 50) throw new Error('maxRewards must be an integer from 1 to 50');
    this.controls = profile?.adControls ?? {};
    this.session = profile?.session ?? {};
    this.adb = adb; this.ocr = ocr; this.dryRun = dryRun; this.maxRewards = maxRewards;
    this.timeoutMs = timeoutMs; this.sleep = sleep; this.now = now;
  }

  async observe(phase) {
    const foreground = await this.adb.foregroundPackage();
    let entries;
    try { entries = parseUiText(await this.adb.uiHierarchy()); }
    catch {
      // 切屏动画可能使节点采集暂时失败；重试后改用新截图，绝不复用旧节点。
      await this.sleep(1500);
      try { entries = parseUiText(await this.adb.uiHierarchy()); }
      catch { entries = []; }
    }
    if (foreground === APP && phase === 'startup' && entries.length === 0) return { state: 'loading' };
    const effectivePhase = phase === 'startup' ? 'entry' : phase;
    const classify = (items, size) => {
      if (foreground === APP && items.some((item) => matchesAny(item.text, this.session.runningGamePatterns))) {
        return { state: 'game-running' };
      }
      return classifyAdScreen(items, foreground, effectivePhase, this.controls, size);
    };
    let state = classify(entries);
    const incomplete = (value) => value.state === 'unknown' || (['result-overlay', 'installer', 'exit-prompt', 'browse-prompt', 'ad-complete', 'navigation', 'mine', 'refresh-welfare', 'refresh-mine'].includes(value.state) && !value.target) || (value.state === 'reward' && !value.target) || (['mine', 'refreshed'].includes(value.state) && value.balance === null);
    if (incomplete(state)) {
      const image = await this.adb.screenshot();
      const size = { width: image.readUInt32BE(16), height: image.readUInt32BE(20) };
      const visual = await recognizeRegions(image, this.ocr, effectivePhase, (items) => !incomplete(classify([...entries, ...items], size)));
      const combined = [...entries, ...visual];
      state = classify(combined, size);
    }
    return state;
  }


  async run() {
    return withInputMode(this.dryRun, () => this.runSession());
  }

  /** 用阶段处理表限制每一类动作。返回停止原因即退出，其他情况必须重新观察。 */
  actions(ctx) {
    const { result } = ctx;
    const tap = async (target, waitMs) => {
      if (!target) return 'target-not-found';
      const point = center(target);
      await this.adb.tap(point.x, point.y);
      await this.sleep(waitMs);
    };
    const retryClose = async (state) => {
      if (!state.target) {
        if (++ctx.closeRetries > 3) return 'ad-complete-target-not-found';
        await this.sleep(5000);
        return;
      }
      // 只有同一阶段再次看见有效按钮才点。左右跳过可能随倒计时移动，以新帧为准。
      const confirmed = await this.observe(ctx.observedPhase);
      ctx.record(confirmed);
      if (confirmed.state !== state.state || !confirmed.target) {
        await this.sleep(2000);
        return;
      }
      ctx.closeRetries = 0;
      if (state.state === 'ad-close') ctx.watchedCountdown = false;
      return tap(confirmed.target, 3000);
    };
    const recordAward = async (state) => {
      if (ctx.awaitingAd && state.state === 'reward') {
        await this.sleep(3000);
        return;
      }
      if (result.startBalanceMinutes === null) return 'existing-result-unconfirmed';
      if (state.reward != null && ctx.freshAd) {
        result.reportedRewards.push(state.reward);
        ctx.freshAd = false;
      }
      if (state.state === 'exhausted' || result.reportedRewards.length >= this.maxRewards) {
        ctx.stopReason = state.state === 'exhausted' ? 'daily-limit' : 'reward-limit';
        await this.adb.back();
        ctx.phase = 'refresh-welfare';
        await this.sleep(3000);
        return;
      }
      if (!result.reportedRewards.length) return 'existing-result-unconfirmed';
      if (!state.target) return 'continue-target-not-found';
      ctx.continueCount = 0;
      ctx.overlayCount = 0;
      ctx.awaitingAd = true;
      ctx.watchedCountdown = false;
      return tap(state.target, 5000);
    };
    return new Map([
      ['failed', () => 'ad-incomplete'],
      ['result-overlay', async (state) => {
        if (!state.target || ++ctx.overlayCount > 2) return 'result-overlay-unverified';
        const confirmed = await this.observe(ctx.observedPhase);
        ctx.record(confirmed);
        if (confirmed.state !== state.state || !confirmed.target) return 'result-overlay-changed';
        return tap(confirmed.target, 1600);
      }],
      ['installer', (state) => state.target ? tap(state.target, 1000) : 'installer-cancel-not-found'],
      ['store', async () => {
        await this.sleep(17000);
        if (!STORES.has(await this.adb.foregroundPackage())) return 'store-foreground-changed';
        await this.adb.back();
        await this.sleep(2000);
      }],
      ['countdown', async () => { await this.sleep(6000); }],
      ['ad-close', retryClose],
      ['ad-complete', retryClose],
      ['exit-prompt', (state) => {
        if (++ctx.continueCount > (this.controls.maxContinue ?? 1)) return 'continue-limit';
        return state.target ? tap(state.target, 3000) : 'exit-prompt-target-not-found';
      }],
      ['browse-prompt', (state) => state.target ? tap(state.target, 3000) : 'browse-prompt-target-not-found'],
      ['navigation', (state) => tap(state.target, 3000)],
      ['refresh-welfare', (state) => { ctx.phase = 'refresh-mine'; return tap(state.target, 3000); }],
      ['refresh-mine', (state) => tap(state.target, 3000)],
      ['refreshed', async (state) => {
        result.endBalanceMinutes = state.balance;
        const delta = state.balance - result.startBalanceMinutes;
        const earned = result.reportedRewards.reduce((sum, seconds) => sum + seconds, 0) / 60;
        if (earned > 0 && delta === 0 && ctx.balanceReads++ < 2) {
          await this.sleep(2500);
          return;
        }
        if (!Number.isFinite(state.balance) || result.startBalanceMinutes === null || delta < 0
          || (earned === 0 ? delta !== 0 : delta <= 0 || Math.abs(delta - earned) >= 1)) return 'balance-unconfirmed';
        result.rewards = [...result.reportedRewards];
        result.status = 'completed';
        return ctx.stopReason;
      }],
      ['mine', (state) => {
        if (!Number.isFinite(state.balance)) return 'starting-balance-unavailable';
        result.startBalanceMinutes = state.balance;
        ctx.phase = 'ad';
        return tap(state.target, 5000);
      }],
      ['reward', recordAward],
      ['exhausted', recordAward],
    ]);
  }

  async runSession() {
    const result = { status: 'stopped', reason: null, rewards: [], reportedRewards: [],
      startBalanceMinutes: null, endBalanceMinutes: null, events: [] };
    const start = this.now();
    const ctx = {
      result, phase: 'entry', closeRetries: 0, continueCount: 0, overlayCount: 0, balanceReads: 0,
      record: (state) => result.events.push({ state: state.state, at: this.now() }),
    };
    const handlers = this.actions(ctx);
    const activeAd = new Set(['countdown', 'browse-prompt', 'ad-complete', 'store', 'installer', 'exit-prompt']);
    let previous;
    let repeats = 0;
    let loading = 0;
    try {
      await this.adb.assertConnected();
      if ((await this.adb.foregroundPackage()) !== APP) {
        if (isReadOnly()) return { ...result, reason: 'app-not-foreground' };
        await this.adb.launch(APP);
        ctx.phase = 'startup';
        await this.sleep(5000);
      }
      while (this.now() - start < this.timeoutMs) {
        ctx.observedPhase = ctx.phase === 'ad' && ctx.watchedCountdown ? 'ad-watching' : ctx.phase;
        const state = await this.observe(ctx.observedPhase);
        ctx.record(state);
        if (isReadOnly()) return { ...result, status: 'dry-run', reason: state.state, observation: state };
        if (ctx.phase === 'startup' && ['loading', 'unknown'].includes(state.state) && loading++ < 3) {
          await this.sleep(5000);
          continue;
        }
        if (ctx.phase === 'startup') ctx.phase = 'entry';
        if (ctx.phase === 'ad' && activeAd.has(state.state)) {
          ctx.awaitingAd = false;
          ctx.freshAd = true;
          if (state.state === 'countdown') ctx.watchedCountdown = true;
        }
        const signature = [state.state, state.seconds].join('/');
        repeats = signature === previous ? repeats + 1 : 0;
        previous = signature;
        if (repeats >= (this.controls.maxUnchanged ?? 10)) { result.reason = 'state-not-progressing'; break; }
        const handler = handlers.get(state.state);
        const stop = handler ? await handler(state) : state.state;
        if (stop) { result.reason = stop; break; }
      }
      result.reason ??= 'timeout';
      return result;
    } catch (error) {
      result.reason = 'error';
      result.error = error.message;
      return result;
    }
  }
}
