// MMD-AR 原 Siwa 真实 WAV 采样交互音效与震动模块（纯 ESM，零外链）
// 职责：加载本地预置的 5 组 24kHz 单声道 16-bit WAV 真实采样（nylon / cotton / heavy / rip / snap，
// 每组含 3 个随机防重复 take），完整还原原 siwa 工程的摩擦、撕裂与松手弹回声学表现与触觉震动。

const AUDIO_KEYS = ['nylon', 'cotton', 'heavy', 'rip', 'snap'];
const INTERACTION_GAIN = 1.08;

/**
 * 创建布料交互音效控制器（基于原 siwa 本地 WAV 真实采样）
 * @param {{ enabled?: boolean, haptics?: boolean }} [options]
 */
export function createClothAudio(options = {}) {
  let enabled = options.enabled !== false;
  let hapticsEnabled = options.haptics !== false;
  let ctx = null;
  let output = null;
  let loadingStarted = false;
  const buffers = Object.create(null);
  const lastTake = Object.create(null);

  let strokeGain = null;
  let nextStrokeAt = 0;
  let lastDragAt = 0;
  let nearLimit = false;

  /**
   * 触发移动端短促震动反馈
   * @param {number} ms
   */
  function pulse(ms) {
    try {
      if (enabled && hapticsEnabled && typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate(ms);
      }
    } catch {
      // 忽略不支持震动的平台异常
    }
  }

  /**
   * 平滑停止当前循环摩擦声
   */
  function stopDrag() {
    if (!strokeGain || !ctx) {
      strokeGain = null;
      return;
    }
    try {
      const now = ctx.currentTime;
      strokeGain.gain.cancelScheduledValues(now);
      strokeGain.gain.setTargetAtTime(0, now, 0.018);
    } catch {
      // 忽略已释放节点异常
    }
    strokeGain = null;
  }

  /**
   * 懒加载并一次性解码全部本地 WAV 采样
   */
  function preloadWavs(audioCtx) {
    if (loadingStarted || typeof fetch !== 'function') return;
    loadingStarted = true;
    for (const key of AUDIO_KEYS) {
      const url = new URL(`./audio/${key}.wav`, import.meta.url);
      fetch(url)
        .then((resp) => (resp.ok ? resp.arrayBuffer() : null))
        .then((arrBuf) => (arrBuf ? audioCtx.decodeAudioData(arrBuf) : null))
        .then((decoded) => {
          if (decoded) buffers[key] = decoded;
        })
        .catch(() => {
          // 离线或单测无 fetch 环境静默跳过
        });
    }
  }

  /**
   * 在用户手势期间确保 AudioContext 就绪并开始预加载 WAV
   */
  function ensureContext() {
    if (!enabled) return null;
    const AudioCtx =
      typeof globalThis !== 'undefined'
        ? (globalThis.AudioContext || globalThis.webkitAudioContext)
        : null;
    if (!AudioCtx) return null;

    if (!ctx) {
      try {
        ctx = new AudioCtx();
        output = ctx.createGain();
        output.gain.value = INTERACTION_GAIN;
        output.connect(ctx.destination);
        preloadWavs(ctx);
      } catch {
        ctx = null;
        return null;
      }
    }
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    return ctx;
  }

  /**
   * 从指定 WAV 的 3 个 take 中随机选取一个非重复片段并经低通滤波播放
   */
  function playTake(key, level, rate, cutoff, isStroke = false) {
    const audioCtx = ensureContext();
    if (!audioCtx || audioCtx.state !== 'running') return 0;
    if (typeof document !== 'undefined' && document.hidden) return 0;
    const buffer = buffers[key];
    if (!buffer) return 0;

    const span = buffer.duration / 3;
    const prev = lastTake[key];
    const take = prev === undefined
      ? Math.floor(Math.random() * 3)
      : (prev + 1 + Math.floor(Math.random() * 2)) % 3;
    lastTake[key] = take;

    try {
      const source = audioCtx.createBufferSource();
      const filter = audioCtx.createBiquadFilter();
      const gain = audioCtx.createGain();
      source.buffer = buffer;
      source.playbackRate.value = rate;
      filter.type = 'lowpass';
      filter.Q.value = 0.65;
      filter.frequency.value = cutoff;
      gain.gain.value = level;

      source.connect(filter);
      filter.connect(gain);
      gain.connect(output);

      if (isStroke) {
        stopDrag();
        strokeGain = gain;
      }
      source.onended = () => {
        if (strokeGain === gain) strokeGain = null;
        try {
          source.disconnect();
          filter.disconnect();
          gain.disconnect();
        } catch {
          // 忽略断开异常
        }
      };
      source.start(audioCtx.currentTime, take * span, span);
      return span / Math.max(0.25, rate);
    } catch {
      return 0;
    }
  }

  /**
   * 播放连续拉扯/卷边摩擦声（对齐原 siwa clothSound.drag）
   * @param {number} speed 归一化拖动速度 0..1
   * @param {number} [load=0.5] 拉扯张力 0..1
   * @param {{ denier?: number, kind?: 'nylon'|'cotton'|'heavy' }} [opts]
   */
  function drag(speed = 0.3, load = 0.5, opts = {}) {
    if (!enabled) return;
    const audioCtx = ensureContext();
    if (!audioCtx) return;

    const clampedLoad = Math.max(0, Math.min(1, Number(load) || 0));
    if (clampedLoad > 0.80 && !nearLimit) {
      pulse(9);
      nearLimit = true;
    }
    if (clampedLoad < 0.67) {
      nearLimit = false;
    }

    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (now - lastDragAt < 15) return;
    lastDragAt = now;

    const clampedSpeed = Math.max(0, Math.min(1, Number(speed) || 0));
    if (clampedSpeed < 0.015) return;

    const key = opts.kind && buffers[opts.kind] ? opts.kind : 'nylon';
    const denier = Number.isFinite(opts.denier) ? opts.denier : 40;
    const body = key === 'nylon' ? (0.60 + denier / 120) : 1.0;
    const baseGain = key === 'nylon' ? 0.17 : 0.29;
    const volume = baseGain * body * Math.sqrt(clampedSpeed) * (0.74 + 0.26 * clampedLoad);
    const rate = 0.87 + 0.22 * clampedSpeed;
    const cutoff = key === 'heavy' ? 4800 : (key === 'cotton' ? 6600 : (4500 + 1600 * clampedSpeed));

    if (now >= nextStrokeAt || !strokeGain) {
      const duration = playTake(key, volume, rate, cutoff, true);
      nextStrokeAt = now + duration * 890;
    }
    if (strokeGain && audioCtx.state === 'running') {
      try {
        const t = audioCtx.currentTime;
        strokeGain.gain.cancelScheduledValues(t);
        strokeGain.gain.setTargetAtTime(volume, t, 0.012);
        strokeGain.gain.setTargetAtTime(0, t + 0.065, 0.027);
      } catch {
        // 忽略调度异常
      }
    }
  }

  /**
   * 播放丝袜撕裂声（对齐原 siwa clothSound.tear）
   */
  function tear() {
    if (!enabled) return;
    pulse(16);
    stopDrag();
    playTake('rip', 0.25, 1.12, 6500, false);
  }

  /**
   * 播放松手弹回皮肤拍打声（对齐原 siwa clothSound.contact）
   * @param {number} liftRatio 离肤幅度 0..1
   * @param {number} [speed=0.4] 回弹速度 0..1
   */
  function snap(liftRatio = 0.5, speed = 0.4) {
    if (!enabled) return;
    stopDrag();
    const lift = Math.max(0, Math.min(1, Number(liftRatio) || 0));
    const spd = Math.max(0, Math.min(1, Number(speed) || 0));
    const strength = Math.min(1, 0.72 * lift + 0.28 * spd);
    if (strength > 0.035) {
      playTake('snap', 0.23 * strength, 0.90 + strength * 0.10, 1450 + strength * 1350, false);
    }
  }

  function setEnabled(flag) {
    enabled = Boolean(flag);
    if (!enabled) {
      stopDrag();
    } else {
      ensureContext();
    }
    if (output && ctx) {
      try {
        output.gain.setTargetAtTime(enabled ? INTERACTION_GAIN : 0, ctx.currentTime, 0.008);
      } catch {
        // 忽略增益更新异常
      }
    }
    return enabled;
  }

  function setHapticsEnabled(flag) {
    hapticsEnabled = Boolean(flag);
    return hapticsEnabled;
  }

  function isEnabled() {
    return enabled;
  }

  function dispose() {
    stopDrag();
    if (ctx && typeof ctx.close === 'function') {
      ctx.close().catch(() => {});
    }
    ctx = null;
    output = null;
  }

  return {
    drag,
    stopDrag,
    tear,
    snap,
    setEnabled,
    setHapticsEnabled,
    isEnabled,
    dispose,
  };
}
