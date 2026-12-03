// Kaldi 80 维 Fbank + SenseVoice LFR(7,6) + CMVN 前端与 CTC 贪心解码（纯 JS 零依赖）。
const SAMPLE_RATE = 16000;
const FRAME_LEN = 400;
const FRAME_SHIFT = 160;
const N_FFT = 512;
const NUM_MEL = 80;

function hzToMel(hz) {
  return 1127.0 * Math.log(1.0 + hz / 700.0);
}

// 预计算 512 点基-2 FFT 旋转因子与位反转表
const BIT_REV = new Uint16Array(N_FFT);
for (let i = 0, j = 0; i < N_FFT; i++) {
  BIT_REV[i] = j;
  let bit = N_FFT >> 1;
  while (j & bit) { j ^= bit; bit >>= 1; }
  j ^= bit;
}

function fft512(re, im) {
  for (let i = 0; i < N_FFT; i++) {
    const j = BIT_REV[i];
    if (i < j) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  for (let len = 2; len <= N_FFT; len <<= 1) {
    const ang = (-2.0 * Math.PI) / len;
    const wlenR = Math.cos(ang);
    const wlenI = Math.sin(ang);
    const half = len >> 1;
    for (let i = 0; i < N_FFT; i += len) {
      let wr = 1.0, wi = 0.0;
      for (let k = 0; k < half; k++) {
        const u = i + k, v = u + half;
        const ur = re[u], ui = im[u];
        const vr = re[v] * wr - im[v] * wi;
        const vi = re[v] * wi + im[v] * wr;
        re[u] = ur + vr; im[u] = ui + vi;
        re[v] = ur - vr; im[v] = ui - vi;
        const nwr = wr * wlenR - wi * wlenI;
        wi = wr * wlenI + wi * wlenR;
        wr = nwr;
      }
    }
  }
}

export class SenseVoiceFrontend {
  constructor(meta) {
    this.meta = meta;
    this.window = new Float32Array(FRAME_LEN);
    for (let i = 0; i < FRAME_LEN; i++) {
      this.window[i] = 0.54 - 0.46 * Math.cos((2.0 * Math.PI * i) / (FRAME_LEN - 1));
    }

    const melLow = hzToMel(20.0);
    const melHigh = hzToMel(SAMPLE_RATE * 0.5);
    const melDelta = (melHigh - melLow) / (NUM_MEL + 1);
    const binWidth = SAMPLE_RATE / N_FFT;
    const numFftBins = N_FFT >> 1;

    this.melBins = [];
    for (let b = 0; b < NUM_MEL; b++) {
      const left = melLow + b * melDelta;
      const center = melLow + (b + 1) * melDelta;
      const right = melLow + (b + 2) * melDelta;
      let first = -1, last = -1;
      const tmp = new Float32Array(numFftBins + 1);
      for (let k = 0; k < numFftBins; k++) {
        const mel = hzToMel(binWidth * k);
        if (mel > left && mel < right) {
          tmp[k] = mel <= center ? (mel - left) / (center - left) : (right - mel) / (right - center);
          if (first < 0) first = k;
          last = k;
        }
      }
      this.melBins.push(first < 0
        ? { start: 0, weights: new Float32Array(0) }
        : { start: first, weights: tmp.slice(first, last + 1) });
    }
  }

  compute(samples) {
    const n = samples.length;
    if (n < FRAME_LEN) return { features: new Float32Array(0), T: 0 };

    const numFrames = 1 + Math.floor((n - FRAME_LEN) / FRAME_SHIFT);
    const scale = this.meta.normalizeSamples === 0 ? 32768.0 : 1.0;
    const fbank = new Float32Array(numFrames * NUM_MEL);
    const re = new Float32Array(N_FFT);
    const im = new Float32Array(N_FFT);
    const power = new Float32Array((N_FFT >> 1) + 1);

    for (let f = 0; f < numFrames; f++) {
      const off = f * FRAME_SHIFT;
      let mean = 0;
      for (let i = 0; i < FRAME_LEN; i++) {
        const v = samples[off + i] * scale;
        re[i] = v;
        mean += v;
      }
      mean /= FRAME_LEN;
      for (let i = 0; i < FRAME_LEN; i++) re[i] -= mean;
      for (let i = FRAME_LEN - 1; i > 0; i--) re[i] -= 0.97 * re[i - 1];
      re[0] -= 0.97 * re[0];
      for (let i = 0; i < FRAME_LEN; i++) re[i] *= this.window[i];
      re.fill(0, FRAME_LEN);
      im.fill(0);

      fft512(re, im);

      for (let k = 0; k <= (N_FFT >> 1); k++) {
        power[k] = re[k] * re[k] + im[k] * im[k];
      }
      const dstOff = f * NUM_MEL;
      for (let b = 0; b < NUM_MEL; b++) {
        const bin = this.melBins[b];
        const ws = bin.weights;
        const s = bin.start;
        let e = 0;
        for (let j = 0; j < ws.length; j++) e += power[s + j] * ws[j];
        fbank[dstOff + b] = Math.log(Math.max(e, 1.1920928955078125e-7));
      }
    }

    const W = this.meta.lfrWindowSize || 7;
    const S = this.meta.lfrWindowShift || 6;
    const dim = W * NUM_MEL;
    const negMean = this.meta.negMean;
    const invStd = this.meta.invStddev;
    const hasCmvn = negMean && invStd && negMean.length === dim && invStd.length === dim;

    if (numFrames < W) {
      const out = new Float32Array(dim);
      for (let w = 0; w < W; w++) {
        const srcF = Math.min(w, numFrames - 1);
        out.set(fbank.subarray(srcF * NUM_MEL, (srcF + 1) * NUM_MEL), w * NUM_MEL);
      }
      if (hasCmvn) for (let d = 0; d < dim; d++) out[d] = (out[d] + negMean[d]) * invStd[d];
      return { features: out, T: 1 };
    }

    const outT = Math.floor((numFrames - W) / S) + 1;
    const out = new Float32Array(outT * dim);
    for (let t = 0; t < outT; t++) {
      const dstOff = t * dim;
      const srcOff = t * S * NUM_MEL;
      out.set(fbank.subarray(srcOff, srcOff + dim), dstOff);
      if (hasCmvn) {
        for (let d = 0; d < dim; d++) {
          out[dstOff + d] = (out[dstOff + d] + negMean[d]) * invStd[d];
        }
      }
    }
    return { features: out, T: outT };
  }

  resolveLanguage(lang = 'auto') {
    const key = String(lang || 'auto').toLowerCase();
    return this.meta.langIds[key] ?? this.meta.langIds.auto ?? 0;
  }

  resolveTextNorm(useItn = true) {
    return useItn ? this.meta.withItn : this.meta.withoutItn;
  }
}

export class SenseVoiceTokenizer {
  constructor(tokensText) {
    this.tokens = [];
    const lines = tokensText.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const pos = line.lastIndexOf(' ');
      if (pos < 0) continue;
      const id = Number(line.slice(pos + 1));
      if (Number.isInteger(id) && id >= 0) {
        this.tokens[id] = line.slice(0, pos);
      }
    }
  }

  decodeIds(ids) {
    const start = ids.length > 4 ? 4 : 0;
    let raw = '';
    let prev = -1;
    for (let t = start; t < ids.length; t++) {
      const id = ids[t];
      if (id !== prev && id !== 0) {
        const tok = this.tokens[id];
        if (tok && !(tok.startsWith('<|') && tok.endsWith('|>'))) {
          raw += tok;
        }
      }
      prev = id;
    }
    return raw.replace(/\u2581/g, ' ').trim();
  }
}
