// MMD-AR 丝袜纯 WebAudio 程序化交互音效与移动端触觉震动模块（纯 ESM，零外部音频依赖）
// 职责：合成拉扯摩擦声（drag）、撕裂破洞声（tear）与松手弹回拍打声（snap），支持开关静音与无音频环境安全回退。

export function createClothAudio(options = {}) {
  let enabled = options.enabled !== false;
  let ctx = null;
  let masterGain = null;
  let noiseBuffer = null;
  let dragSource = null;
  let dragFilter = null;
  let dragGain = null;
  let lastDragTime = 0;

  function ensureContext() {
    if (!enabled) return null;
    const AudioCtx = typeof window !== 'undefined'
      ? (window.AudioContext || window.webkitAudioContext)
      : null;
    if (!AudioCtx) return null;
    try {
      if (!ctx) {
        ctx = new AudioCtx();
        masterGain = ctx.createGain();
        masterGain.gain.value = 0.65;
        masterGain.connect(ctx.destination);

        // 预生成 1.5 秒白噪声缓冲供摩擦与撕裂音效复用
        const len = Math.floor(ctx.sampleRate * 1.5);
        noiseBuffer = ctx.createBuffer(1, len, ctx.sampleRate);
        const data = noiseBuffer.getChannelData(0);
        for (let i = 0; i < len; i++) {
          data[i] = Math.random() * 2 - 1;
        }
      }
      if (ctx.state === 'suspended') {
        ctx.resume?.().catch?.(() => {});
      }
      return ctx;
    } catch {
      return null;
    }
  }

  function vibrate(ms) {
    if (!enabled) return;
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate(ms);
      }
    } catch {
      // 忽略桌面或权限受限环境
    }
  }

  function ensureDragLoop(audioCtx) {
    if (dragSource && dragGain && dragFilter) return;
    dragSource = audioCtx.createBufferSource();
    dragSource.buffer = noiseBuffer;
    dragSource.loop = true;

    dragFilter = audioCtx.createBiquadFilter();
    dragFilter.type = 'bandpass';
    dragFilter.frequency.value = 2400;
    dragFilter.Q.value = 1.6;

    dragGain = audioCtx.createGain();
    dragGain.gain.value = 0;

    dragSource.connect(dragFilter);
    dragFilter.connect(dragGain);
    dragGain.connect(masterGain);
    dragSource.start();
  }

  /**
   * 拉扯丝袜摩擦声（随拖动速度与张力调制频点与音量）
   */
  function drag(speed = 0.4, tension = 0.3) {
    if (!enabled) return;
    const nowMs = performance.now();
    if (nowMs - lastDragTime < 45) return;
    lastDragTime = nowMs;

    const audioCtx = ensureContext();
    if (!audioCtx || !noiseBuffer) return;
    try {
      ensureDragLoop(audioCtx);
      const t = audioCtx.currentTime;
      const spd = Math.max(0, Math.min(1, Number(speed) || 0));
      const ten = Math.max(0, Math.min(1, Number(tension) || 0));
      const vol = Math.min(0.14, 0.02 + spd * 0.08 + ten * 0.04);
      dragFilter.frequency.setTargetAtTime(1800 + spd * 1400 + ten * 1200, t, 0.02);
      dragGain.gain.cancelScheduledValues(t);
      dragGain.gain.setTargetAtTime(vol, t, 0.015);
      dragGain.gain.setTargetAtTime(0, t + 0.07, 0.035);
    } catch {
      // 忽略播放异常
    }
  }

  function stopDrag() {
    if (!ctx || !dragGain) return;
    try {
      const t = ctx.currentTime;
      dragGain.gain.cancelScheduledValues(t);
      dragGain.gain.setTargetAtTime(0, t, 0.02);
    } catch {
      // 忽略
    }
  }

  /**
   * 受力拉破丝袜瞬间“嘶啦”撕裂声 + 16ms 触觉短震动
   */
  function tear() {
    if (!enabled) return;
    stopDrag();
    vibrate(16);
    const audioCtx = ensureContext();
    if (!audioCtx || !noiseBuffer) return;
    try {
      const t = audioCtx.currentTime;
      const src = audioCtx.createBufferSource();
      src.buffer = noiseBuffer;
      const filter = audioCtx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(5200, t);
      filter.frequency.exponentialRampToValueAtTime(1900, t + 0.16);
      filter.Q.value = 0.9;

      const gain = audioCtx.createGain();
      gain.gain.setValueAtTime(0.001, t);
      gain.gain.linearRampToValueAtTime(0.32, t + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.18);

      src.connect(filter);
      filter.connect(gain);
      gain.connect(masterGain);
      src.start(t);
      src.stop(t + 0.19);
    } catch {
      // 忽略
    }
  }

  /**
   * 松手丝袜弹性拍回大腿“啪”回弹声
   * @param {number} liftRatio 0..1 释放前拉离强度
   */
  function snap(liftRatio = 0.5) {
    if (!enabled) return;
    stopDrag();
    const strength = Math.max(0, Math.min(1, Number(liftRatio) || 0));
    if (strength < 0.06) return;
    vibrate(Math.round(6 + strength * 8));
    const audioCtx = ensureContext();
    if (!audioCtx || !noiseBuffer) return;
    try {
      const t = audioCtx.currentTime;
      // 1. 低频软肉拍击感（正弦快速降频）
      const osc = audioCtx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(165 + strength * 65, t);
      osc.frequency.exponentialRampToValueAtTime(52, t + 0.085);
      const oscGain = audioCtx.createGain();
      oscGain.gain.setValueAtTime(0.001, t);
      oscGain.gain.linearRampToValueAtTime(0.24 * strength, t + 0.006);
      oscGain.gain.exponentialRampToValueAtTime(0.001, t + 0.095);
      osc.connect(oscGain);
      oscGain.connect(masterGain);
      osc.start(t);
      osc.stop(t + 0.1);

      // 2. 短促纤维轻拍噪声
      const src = audioCtx.createBufferSource();
      src.buffer = noiseBuffer;
      const filter = audioCtx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 1400 + strength * 1200;
      const nGain = audioCtx.createGain();
      nGain.gain.setValueAtTime(0.16 * strength, t);
      nGain.gain.exponentialRampToValueAtTime(0.001, t + 0.055);
      src.connect(filter);
      filter.connect(nGain);
      nGain.connect(masterGain);
      src.start(t);
      src.stop(t + 0.06);
    } catch {
      // 忽略
    }
  }

  function setEnabled(next) {
    enabled = Boolean(next);
    if (!enabled) stopDrag();
  }

  function dispose() {
    stopDrag();
    try {
      dragSource?.stop?.();
      ctx?.close?.();
    } catch {
      // 忽略
    }
    dragSource = null;
    ctx = null;
  }

  return {
    drag,
    stopDrag,
    tear,
    snap,
    setEnabled,
    isEnabled: () => enabled,
    dispose,
  };
}
