import { locateButton, readArea } from './daily-vision.js';
import { exitCloud } from './cloud-exit.js';
import { guardDriver, isReadOnly, withInputMode } from '../execution/input-guard.js';
import { compilePatterns, matchFirstPattern } from './reward-claim-executor.js';

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 必须立刻交还人工的认证/解锁提示模式。 */
export const DEFAULT_AUTH_PATTERNS = [
  /登录失效/,
  /用户协议|隐私政策|授权登录|人机验证|同意.*条款/,
  /重新登录/,
  /验证码/,
  /请输入密码/,
  /实名认证/,
  /账号登录/,
  /请先登录/,
  /扫码登录/,
];

/** 严禁自动点击、必须交还人工的付费/时长不足提示模式。 */
export const DEFAULT_PAID_PATTERNS = [
  /免费时长不足/,
  /时长不足/,
  /购买时长/,
  /开通会员/,
  /立即充值/,
  /月卡/,
  /付费通道/,
  /确认支付/,
];

/** 云游戏排队等待模式（必须保活轮询，严禁重开/取消丢队列）。 */
export const DEFAULT_QUEUE_PATTERNS = [
  /排队中/,
  /当前排队/,
  /前方还有/,
  /预计等待/,
  /正在排队/,
];

/** 加载/资源校验等待模式。 */
export const DEFAULT_LOADING_PATTERNS = [
  /加载中/,
  /资源校验/,
  /正在连接/,
  /进入游戏中/,
  /请稍候/,
];

/** 严禁作为“无害弹窗”自动关闭的敏感关键词护栏。 */
const UNSAFE_POPUP_PATTERNS = [
  ...DEFAULT_AUTH_PATTERNS,
  ...DEFAULT_PAID_PATTERNS,
  /购买/,
  /充值/,
  /删除/,
];

/**
 * 表驱动会话守护器（杜绝大段 if-else）。
 * 覆盖：安卓息屏 KEYCODE_WAKEUP 唤醒、云排队保活轮询、加载等待、无害弹窗关闭、
 * 黑屏/黑底红点熔断、登录认证/付费提示人工交接，以及结束时的二次复停/退回云首页/保留客户端策略。
 */
export class SessionGuard {
  constructor(options = {}) {
    if (!options.vision) throw new Error('VisionPipeline is required');
    this.vision = options.vision;
    this.driver = guardDriver(options.driver) ?? null;
    this.adb = options.adb ?? null;
    this.now = options.now ?? (() => Date.now());
    this.sleep = options.sleep ?? defaultSleep;
    this.recoveryHandlers = new Map();
    this.shutdownHandlers = new Map();
    this.registerDefaults();
  }

  /** 注册自定义异常/状态恢复处理器。 */
  registerRecovery(state, handler) {
    if (typeof state !== 'string' || !state.trim()) throw new Error('recovery state is required');
    if (typeof handler !== 'function') throw new Error('recovery handler must be a function');
    this.recoveryHandlers.set(state.trim(), handler);
    return this;
  }

  /** 注册自定义会话退出策略处理器。 */
  registerShutdown(mode, handler) {
    if (typeof mode !== 'string' || !mode.trim()) throw new Error('shutdown mode is required');
    if (typeof handler !== 'function') throw new Error('shutdown handler must be a function');
    this.shutdownHandlers.set(mode.trim(), handler);
    return this;
  }

  registerDefaults() {
    // 恢复策略表
    this.registerRecovery('screen-off', async (ctx) => {
      if (!this.adb?.wakeup) return { action: 'handoff-human', reason: 'adb-wakeup-unavailable' };
      if (ctx.dryRun) return { action: 'dry-run', reason: 'would-wakeup-screen' };
      await this.adb.wakeup();
      const wakeSettleMs = Math.max(0, Number(ctx.spec.wakeSettleMs ?? 1200));
      if (wakeSettleMs > 0) await this.sleep(wakeSettleMs);
      return { action: 'retry', detail: { wokeUp: true } };
    });

    this.registerRecovery('cloud-queue', async (ctx) => {
      // 云游戏排队保活：只等待并复查，严禁点击开始/取消或重启丢队列
      const pollMs = Math.max(0, Number(ctx.options.queuePollMs ?? ctx.spec.queuePollMs ?? 25000));
      if (pollMs > 0) await this.sleep(pollMs);
      return { action: 'wait-queue', detail: ctx.classification.detail };
    });

    this.registerRecovery('loading', async (ctx) => {
      const pollMs = Math.max(0, Number(ctx.options.loadingPollMs ?? ctx.spec.loadingPollMs ?? 4000));
      if (pollMs > 0) await this.sleep(pollMs);
      return { action: 'wait', detail: ctx.classification.detail };
    });

    this.registerRecovery('known-popup', async (ctx) => {
      const popup = ctx.classification.popup;
      if (!popup?.dismissPoint) return { action: 'handoff-ai', reason: 'known-popup-missing-dismiss-point' };
      if (ctx.dryRun) return { action: 'dry-run', reason: `would-dismiss-popup:${popup.id}` };
      if (!this.driver?.tapPoint) return { action: 'handoff-ai', reason: 'tap-driver-unavailable' };
      if (popup.confirmPatterns) {
        const ocr = await readArea(this.vision, ctx.frame);
        const button = locateButton(ctx.frame, ocr, { patterns: popup.confirmPatterns });
        if (!button || Math.abs(button.x / ctx.frame.width - popup.dismissPoint.x) > .1
          || Math.abs(button.y / ctx.frame.height - popup.dismissPoint.y) > .07) {
          return { action: 'handoff-ai', reason: 'dismiss-button-unverified' };
        }
      }
      await this.driver.tapPoint(popup.dismissPoint, ctx.frame);
      const settleMs = Math.max(0, Number(popup.settleMs ?? ctx.spec.popupSettleMs ?? 600));
      if (settleMs > 0) await this.sleep(settleMs);
      return { action: 'retry', detail: { dismissedPopup: popup.id } };
    });

    this.registerRecovery('red-dot-black', async () => ({
      action: 'abort-handoff',
      reason: 'red-dot-black',
    }));

    this.registerRecovery('black-screen', async () => ({
      action: 'abort-handoff',
      reason: 'black-screen',
    }));

    this.registerRecovery('auth-required', async (ctx) => ({
      action: 'handoff-human',
      reason: 'auth-required',
      detail: ctx.classification.detail,
    }));

    this.registerRecovery('paid-prompt', async (ctx) => ({
      action: 'handoff-human',
      reason: 'paid-prompt',
      detail: ctx.classification.detail,
    }));

    this.registerRecovery('game-running', async (ctx) => ({
      action: 'handoff-human',
      reason: 'game-session-already-running',
      detail: ctx.classification.detail,
    }));

    // 结束会话策略表
    this.registerShutdown('adb-force-stop', async (profile) => {
      if (!this.adb?.forceStopAndVerify) {
        return { stopped: false, reason: 'adb-force-stop-unavailable' };
      }
      if (!profile.packageName) {
        return { stopped: false, reason: 'missing-package-name' };
      }
      const cfg = profile.shutdown ?? {};
      return await this.adb.forceStopAndVerify(profile.packageName, {
        userId: Number(cfg.userId ?? 0),
        retries: Number(cfg.retries ?? 2),
        delayMs: Number(cfg.delayMs ?? 3000),
      });
    });

    const exit = async (profile, ctx) => {
      try { return await exitCloud(this, profile, ctx); }
      catch { return { stopped: false, reason: 'cloud-exit-interrupted' }; }
    };
    this.registerShutdown('cloud-exit', exit);
    this.registerShutdown('browser-cloud-exit', exit);

    this.registerShutdown('keep-client', async (profile) => ({
      stopped: false,
      preserved: true,
      packageName: profile.packageName ?? null,
      reason: 'keep-client-configured',
    }));

    this.registerShutdown('none', async () => ({
      stopped: false,
      preserved: true,
      reason: 'no-shutdown-required',
    }));
  }

  /** 按安全优先级表分类当前画面状态（认证/付费 > 运行冲突 > 排队 > 加载 > 已知无害弹窗 > 就绪）。 */
  async classifyFrame(packet, spec = {}) {
    const scanRoi = spec.scanRoi ?? [0.05, 0.05, 0.95, 0.95];
    const ocr = await this.vision.readRoiOcr(packet, scanRoi, {
      shortSide: Number(spec.ocrShortSide ?? 512), bypassCache: true,
    });
    const text = ocr.text;

    const priorityChecks = [
      {
        state: 'auth-required',
        patterns: [...DEFAULT_AUTH_PATTERNS, ...compilePatterns(spec.authPatterns ?? [])],
      },
      {
        state: 'paid-prompt',
        patterns: [...DEFAULT_PAID_PATTERNS, ...compilePatterns(spec.paidPatterns ?? [])],
      },
      {
        state: 'game-running',
        patterns: compilePatterns(spec.runningGamePatterns ?? []),
      },
      {
        state: 'cloud-queue',
        patterns: [...DEFAULT_QUEUE_PATTERNS, ...compilePatterns(spec.queuePatterns ?? [])],
      },
      {
        state: 'loading',
        patterns: [...DEFAULT_LOADING_PATTERNS, ...compilePatterns(spec.loadingPatterns ?? [])],
      },
    ];

    for (const check of priorityChecks) {
      if (!check.patterns.length) continue;
      const hit = matchFirstPattern(text, check.patterns);
      if (hit) {
        return { state: check.state, detail: { matchedPattern: hit, text } };
      }
    }

    // 匹配无害已知弹窗，同时强制校验不包含任何付费/认证/删除危险词
    for (const popup of spec.knownPopups ?? []) {
      const popupOcr = popup.roi
        ? await this.vision.readRoiOcr(packet, popup.roi, { shortSide: 384 })
        : ocr;
      const unsafeHit = matchFirstPattern(popupOcr.text, UNSAFE_POPUP_PATTERNS);
      if (unsafeHit) continue;
      const hit = matchFirstPattern(popupOcr.text, compilePatterns(popup.patterns ?? []));
      if (hit) {
        return { state: 'known-popup', popup, detail: { popupId: popup.id, matchedPattern: hit, text: popupOcr.text } };
      }
    }

    const readyPatterns = compilePatterns(spec.readyPatterns ?? []);
    if (readyPatterns.length) {
      const readyHit = matchFirstPattern(text, readyPatterns);
      if (readyHit) {
        return { state: 'ready', detail: { matchedPattern: readyHit, text } };
      }
      if (spec.requireExplicitReady === true) {
        return { state: 'unknown', detail: { text } };
      }
    }

    return { state: spec.requireExplicitReady ? 'unknown' : 'ready', detail: { text } };
  }

  /** 确保目标游戏会话处于可操作就绪状态；遇到认证/付费/严重异常立即交还。 */
  async ensureReady(gameProfile, options = {}, trace) {
    return withInputMode(options.dryRun, () => this.checkReady(gameProfile, options, trace));
  }

  async checkReady(gameProfile, options, trace) {
    const spec = gameProfile?.session ?? {};
    const maxChecks = Math.max(1, Number(options.maxChecks ?? spec.maxChecks ?? 12));
    const dryRun = isReadOnly() || options.dryRun !== false;
    const events = [];
    let lastActionAt = 0;

    for (let check = 0; check < maxChecks; check += 1) {
      // 1. 安卓息屏前置检测：唤醒不按电源键
      if (gameProfile?.platform === 'android-adb' && this.adb?.isScreenOn) {
        const screenOn = await this.adb.isScreenOn();
        if (!screenOn) {
          const handler = this.recoveryHandlers.get('screen-off');
          const res = await handler({ spec, options, dryRun, trace });
          events.push({ check, state: 'screen-off', action: res.action, reason: res.reason });
          if (res.action !== 'retry') {
            return { status: res.action, reason: res.reason ?? 'screen-off', events };
          }
          lastActionAt = this.now();
          continue;
        }
      }

      // 2. 抓新鲜帧并先检渲染故障（黑屏/黑底红点）
      const packet = await this.vision.captureFresh({ minCapturedAt: lastActionAt });
      if (packet.anomaly !== 'none') {
        await trace?.recordFrame?.('session-anomaly', packet, { check, anomaly: packet.anomaly });
        const anomalyHandler = this.recoveryHandlers.get(packet.anomaly);
        const res = anomalyHandler
          ? await anomalyHandler({ frame: packet, spec, options, dryRun, trace })
          : { action: 'abort-handoff', reason: packet.anomaly };
        events.push({ check, state: packet.anomaly, action: res.action });
        return { status: res.action, reason: res.reason ?? packet.anomaly, events, frameSeq: packet.frameSeq };
      }

      // 3. 语义分类与策略表分发
      const classification = await this.classifyFrame(packet, spec);
      events.push({ check, state: classification.state, detail: classification.detail });
      if (classification.state === 'ready') {
        return {
          status: 'ready',
          reason: 'session-ready',
          events,
          frameSeq: packet.frameSeq,
          frame: packet,
        };
      }

      const handler = this.recoveryHandlers.get(classification.state);
      if (!handler) {
        await trace?.recordFrame?.('session-unknown', packet, { check, classification });
        return {
          status: 'handoff-ai',
          reason: `unknown-session-state:${classification.state}`,
          events,
          detail: classification.detail,
        };
      }

      const res = await handler({ frame: packet, classification, spec, options, dryRun, trace });
      events[events.length - 1].action = res.action;
      if (res.action === 'abort-handoff' || res.action === 'handoff-human' || res.action === 'handoff-ai' || res.action === 'dry-run') {
        await trace?.recordFrame?.(`session-${classification.state}`, packet, { check, classification, res });
        return {
          status: res.action,
          reason: res.reason ?? classification.state,
          events,
          detail: classification.detail,
        };
      }
      lastActionAt = this.now();
    }

    return {
      status: 'timeout',
      reason: 'session-guard-max-checks-exceeded',
      events,
    };
  }

  /** 按游戏平台策略结束会话（ADB 二次复停 / 浏览器退回启动页 / 保留客户端）。 */
  async shutdown(gameProfile, options = {}, trace) {
    const mode = gameProfile?.shutdown?.mode ?? 'none';
    const handler = this.shutdownHandlers.get(mode);
    if (!handler) {
      return { status: 'blocked', mode, reason: `unsupported-shutdown-mode:${mode}` };
    }
    const dryRun = isReadOnly() || options.dryRun !== false;
    if (dryRun && mode !== 'keep-client' && mode !== 'none') {
      return {
        status: 'dry-run',
        mode,
        packageName: gameProfile?.packageName ?? null,
        reason: `would-shutdown:${mode}`,
      };
    }
    const result = await withInputMode(dryRun, () => handler(gameProfile, { trace, options }));
    const ok = Boolean(result.stopped || result.preserved);
    return {
      status: ok ? 'completed' : 'uncertain',
      mode,
      ...result,
    };
  }
}
