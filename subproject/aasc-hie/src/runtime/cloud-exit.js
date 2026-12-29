import { locateButton, matchesAny, readArea, tapAndRead, unsafeScreen } from './daily-vision.js';

const refused = (reason) => ({ stopped: false, reason });

/** 只读取免费时长标签紧邻的数值，区分手游、端游、付费和广告。 */
export function parseFreeMinutes(text, label = '手游免费时长|剩余时长|免费时长|免费') {
  const pattern = new RegExp('(?:' + label + ')\\s*[:：]?\\s*(?:(\\d+)\\s*小时\\s*)?(?:(\\d+)\\s*分(?:钟)?)?', 'g');
  const matches = [...text.matchAll(pattern)].filter((m) => (m[1] || m[2])
    && !/(?:赠送?|奖励|额外|广告|登录)\s*$/.test(text.slice(0, m.index)));
  if (matches.length !== 1) return null;
  const [, hours, minutes] = matches[0];
  const total = Number(hours ?? 0) * 60 + Number(minutes ?? 0);
  return Number.isSafeInteger(total) && !(hours && Number(minutes) >= 60) ? total : null;
}

function homeBalance(ocr, cfg) {
  if (!matchesAny(ocr.text, cfg.verifyPatterns) || /继续玩|游戏运行中|正在退出|正在结算|正在连接|排队中/.test(ocr.text)) return null;
  if (unsafeScreen.test(ocr.text)) return null;
  return parseFreeMinutes(ocr.text, cfg.balancePattern);
}

async function waitBalance(runtime, profile, firstPacket, ctx) {
  const cfg = profile.shutdown;
  let previous;
  let repeats = 0;
  let packet = firstPacket;
  const limit = Math.min(12, cfg.maxBalanceChecks ?? 6);
  for (let check = 1; check <= limit; check += 1) {
    if (packet.anomaly !== 'none') return refused('invalid-exit-frame');
    const ocr = await readArea(runtime.vision, packet, cfg.verifyRoi);
    const minutes = homeBalance(ocr, cfg);
    await ctx.trace?.recordFrame?.('session-balance', packet, {
      scene: minutes === null ? 'unknown' : 'cloud-home', check, balance: minutes,
    });
    repeats = minutes !== null && minutes === previous ? repeats + 1 : 1;
    previous = minutes;
    const stale = minutes === ctx.options.initialMinutes;
    if (minutes !== null && repeats >= Math.max(2, cfg.stableReads ?? 2) && (!stale || check === limit)) {
      return { cloudExitVerified: true, remainingMinutes: minutes, balanceChecks: check };
    }
    if (check >= limit || unsafeScreen.test(ocr.text)) break;
    const minCapturedAt = runtime.now() + cfg.settleMs;
    await runtime.sleep(cfg.settleMs);
    const fresh = await runtime.vision.captureFresh({ minCapturedAt });
    if (fresh === packet || (fresh.frameSeq != null && fresh.frameSeq <= packet.frameSeq)
      || (fresh.capturedAt != null && fresh.capturedAt < minCapturedAt)) return refused('stale-balance-frame');
    packet = fresh;
  }
  return refused('cloud-balance-unverified');
}

export async function exitCloud(runtime, profile, ctx) {
  const cfg = profile.shutdown;
  if (!cfg.steps?.length || !cfg.verifyPatterns?.length || !cfg.balancePattern) return refused('exit-steps-required');
  if (!runtime.driver?.tapPoint) return refused('tap-driver-unavailable');
  if (runtime.adb?.foregroundPackage && await runtime.adb.foregroundPackage() !== profile.packageName) {
    return refused('foreground-package-mismatch');
  }
  let packet = await runtime.vision.captureFresh();
  for (const [index, step] of cfg.steps.entries()) {
    if (packet.anomaly !== 'none') return refused('invalid-exit-frame');
    const ocr = await readArea(runtime.vision, packet, undefined, 720);
    if (unsafeScreen.test(ocr.text)) return refused('unsafe-exit-page');
    if (homeBalance(ocr, cfg) !== null) break;
    const button = locateButton(packet, ocr, step);
    await ctx.trace?.recordFrame?.('session-exit-step', packet, {
      scene: button ? 'cloud-sidebar' : 'unknown', step: index, verified: Boolean(button), point: button,
    });
    if (!button) return refused('unverified-exit-step-' + index);
    packet = await tapAndRead(runtime, packet, button, cfg.settleMs);
  }
  const verified = await waitBalance(runtime, profile, packet, ctx);
  if (!verified.cloudExitVerified) return verified;
  if (cfg.afterExit === 'preserve' || profile.cloudUrl) return { ...verified, preserved: true, stopped: false };
  if (cfg.afterExit !== 'adb-force-stop') return refused('unknown-exit-policy');
  const stop = await runtime.shutdownHandlers.get('adb-force-stop')(profile, ctx);
  return { ...verified, ...stop };
}
