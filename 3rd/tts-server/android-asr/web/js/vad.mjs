// 使用同一个 RMS 值驱动门限判断和界面；保留约 250ms 预录音，避免截掉首字。
export function createVad(sampleRate, { threshold = 0.01, silenceMs = 500, minSpeechMs = 300 } = {}) {
  let chunks = [], pre = [], start = null, last = null;
  return {
    reset() { chunks = []; pre = []; start = null; last = null; },
    push(samples, now) {
      let sum = 0; for (const sample of samples) sum += sample * sample;
      const rms = samples.length ? Math.sqrt(sum / samples.length) : 0;
      const voiced = rms >= threshold;
      pre.push(samples); while (pre.length > Math.ceil(sampleRate * .25 / Math.max(samples.length, 1))) pre.shift();
      if (voiced && start === null) { start = now; chunks = pre.slice(); }
      else if (start !== null) chunks.push(samples);
      if (voiced) last = now;
      const speechMs = start === null ? 0 : last - start;
      const silentMs = start === null ? 0 : Math.max(0, now - last);
      const remainingMs = Math.max(0, silenceMs - silentMs);
      const atLimit = start !== null && now - start >= 59000;
      const finished = start !== null && (silentMs >= silenceMs || atLimit);
      if (finished) {
        const segment = speechMs >= minSpeechMs ? chunks : null;
        const reason = segment ? (atLimit ? 'limit' : 'silence') : 'short';
        this.reset();
        return { rms, threshold, voiced, speechMs, remainingMs: 0, finished, reason, segment };
      }
      return { rms, threshold, voiced, speechMs, remainingMs, active: start !== null, finished: false, segment: null };
    },
  };
}
