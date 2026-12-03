// 零依赖纯 JS ONNX Protobuf 解析器，直接从 model.int8.onnx 提取 SenseVoiceSmall 拓扑与权重视图。
const textDecoder = new TextDecoder('utf-8');

class PbReader {
  constructor(bytes, start = 0, end = bytes.length) {
    this.bytes = bytes;
    this.pos = start;
    this.end = end;
    this.dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  eof() { return this.pos >= this.end; }
  readVarint() {
    let lo = 0, hi = 0, shift = 0;
    while (this.pos < this.end) {
      const b = this.bytes[this.pos++];
      if (shift < 28) {
        lo |= (b & 0x7f) << shift;
      } else {
        hi |= (b & 0x7f) << (shift - 28);
      }
      if ((b & 0x80) === 0) break;
      shift += 7;
    }
    return hi * 268435456 + (lo >>> 0);
  }
  readFixed32() {
    const v = this.dv.getUint32(this.pos, true);
    this.pos += 4;
    return v;
  }
  readFloat32() {
    const v = this.dv.getFloat32(this.pos, true);
    this.pos += 4;
    return v;
  }
  readSlice() {
    const len = this.readVarint();
    const start = this.pos;
    const end = Math.min(this.pos + len, this.end);
    this.pos = end;
    return new PbReader(this.bytes, start, end);
  }
  readString() {
    const len = this.readVarint();
    const start = this.pos;
    const end = Math.min(this.pos + len, this.end);
    this.pos = end;
    return textDecoder.decode(this.bytes.subarray(start, end));
  }
  skip(wt) {
    if (wt === 0) this.readVarint();
    else if (wt === 1) this.pos = Math.min(this.pos + 8, this.end);
    else if (wt === 2) { const len = this.readVarint(); this.pos = Math.min(this.pos + len, this.end); }
    else if (wt === 5) this.pos = Math.min(this.pos + 4, this.end);
    else this.pos = this.end;
  }
}

function parseNode(r) {
  const inputs = [];
  const outputs = [];
  let opType = '';
  while (!r.eof()) {
    const tag = r.readVarint();
    const field = tag >>> 3;
    const wt = tag & 7;
    if (field === 1 && wt === 2) inputs.push(r.readString());
    else if (field === 2 && wt === 2) outputs.push(r.readString());
    else if (field === 4 && wt === 2) opType = r.readString();
    else r.skip(wt);
  }
  return { inputs, outputs, opType };
}

function parseTensor(r) {
  const dims = [];
  let dataType = 0;
  let name = '';
  let raw = null;
  let floatData = null;
  let int32Data = null;
  while (!r.eof()) {
    const tag = r.readVarint();
    const field = tag >>> 3;
    const wt = tag & 7;
    if (field === 1) {
      if (wt === 0) dims.push(r.readVarint());
      else if (wt === 2) { const sub = r.readSlice(); while (!sub.eof()) dims.push(sub.readVarint()); }
      else r.skip(wt);
    } else if (field === 2 && wt === 0) {
      dataType = r.readVarint();
    } else if (field === 4) {
      if (!floatData) floatData = [];
      if (wt === 5) floatData.push(r.readFloat32());
      else if (wt === 2) { const sub = r.readSlice(); while (sub.pos + 4 <= sub.end) floatData.push(sub.readFloat32()); }
      else r.skip(wt);
    } else if (field === 5) {
      if (!int32Data) int32Data = [];
      if (wt === 0) int32Data.push(r.readVarint());
      else if (wt === 2) { const sub = r.readSlice(); while (!sub.eof()) int32Data.push(sub.readVarint()); }
      else r.skip(wt);
    } else if (field === 8 && wt === 2) {
      name = r.readString();
    } else if (field === 9 && wt === 2) {
      const len = r.readVarint();
      const start = r.pos;
      const end = Math.min(r.pos + len, r.end);
      r.pos = end;
      raw = r.bytes.subarray(start, end);
    } else {
      r.skip(wt);
    }
  }
  return { name, dims, dataType, raw, floatData, int32Data };
}

function asFloat32(t) {
  if (t.floatData) return new Float32Array(t.floatData);
  if (!t.raw) return new Float32Array(0);
  if ((t.raw.byteOffset & 3) === 0) {
    return new Float32Array(t.raw.buffer, t.raw.byteOffset, t.raw.byteLength >> 2);
  }
  const copy = new Uint8Array(t.raw.byteLength);
  copy.set(t.raw);
  return new Float32Array(copy.buffer);
}

function scalarFloat(t) {
  if (t.floatData && t.floatData.length) return t.floatData[0];
  if (t.raw && t.raw.byteLength >= 4) {
    return new DataView(t.raw.buffer, t.raw.byteOffset, 4).getFloat32(0, true);
  }
  return 0;
}

function scalarUint8(t) {
  if (t.int32Data && t.int32Data.length) return t.int32Data[0] & 0xff;
  if (t.raw && t.raw.byteLength >= 1) return t.raw[0];
  return 0;
}

function parseCsvFloats(str) {
  const parts = str.split(',');
  const out = [];
  for (let i = 0; i < parts.length; i++) {
    const s = parts[i].trim();
    if (s) out.push(Number(s));
  }
  return new Float32Array(out);
}

export function parseSenseVoiceOnnx(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  const root = new PbReader(bytes);
  const nodes = [];
  const inits = new Map();
  const meta = {
    lfrWindowSize: 7,
    lfrWindowShift: 6,
    normalizeSamples: 0,
    negMean: null,
    invStddev: null,
    langIds: { auto: 0, zh: 3, en: 4, yue: 7, ja: 11, ko: 12 },
    withItn: 14,
    withoutItn: 15,
  };

  while (!root.eof()) {
    const tag = root.readVarint();
    const field = tag >>> 3;
    const wt = tag & 7;
    if (field === 7 && wt === 2) {
      const g = root.readSlice();
      while (!g.eof()) {
        const gtag = g.readVarint();
        const gf = gtag >>> 3;
        const gwt = gtag & 7;
        if (gf === 1 && gwt === 2) {
          const n = parseNode(g.readSlice());
          if (n.opType !== 'Constant') nodes.push(n);
        } else if (gf === 5 && gwt === 2) {
          const t = parseTensor(g.readSlice());
          inits.set(t.name, t);
        } else {
          g.skip(gwt);
        }
      }
    } else if (field === 14 && wt === 2) {
      const sub = root.readSlice();
      let k = '', v = '';
      while (!sub.eof()) {
        const stag = sub.readVarint();
        const sf = stag >>> 3;
        const swt = stag & 7;
        if (sf === 1 && swt === 2) k = sub.readString();
        else if (sf === 2 && swt === 2) v = sub.readString();
        else sub.skip(swt);
      }
      if (k === 'lfr_window_size') meta.lfrWindowSize = Number(v);
      else if (k === 'lfr_window_shift') meta.lfrWindowShift = Number(v);
      else if (k === 'normalize_samples') meta.normalizeSamples = Number(v);
      else if (k === 'neg_mean') meta.negMean = parseCsvFloats(v);
      else if (k === 'inv_stddev') meta.invStddev = parseCsvFloats(v);
      else if (k === 'lang_auto') meta.langIds.auto = Number(v);
      else if (k === 'lang_zh') meta.langIds.zh = Number(v);
      else if (k === 'lang_en') meta.langIds.en = Number(v);
      else if (k === 'lang_yue') meta.langIds.yue = Number(v);
      else if (k === 'lang_ja') meta.langIds.ja = Number(v);
      else if (k === 'lang_ko') meta.langIds.ko = Number(v);
      else if (k === 'with_itn') meta.withItn = Number(v);
      else if (k === 'without_itn') meta.withoutItn = Number(v);
    } else {
      root.skip(wt);
    }
  }

  const producer = new Map();
  const consumers = new Map();
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    for (const o of n.outputs) producer.set(o, n);
    for (const inp of n.inputs) {
      let arr = consumers.get(inp);
      if (!arr) { arr = []; consumers.set(inp, arr); }
      arr.push(n);
    }
  }

  // 1. embed.weight
  let embedWeight = null;
  for (const n of nodes) {
    if (n.opType === 'Gather' && n.inputs.length >= 2 && n.inputs[1] === 'language') {
      const t = inits.get(n.inputs[0]);
      if (t) { embedWeight = asFloat32(t); break; }
    }
  }
  if (!embedWeight) throw new Error('ONNX 模型缺少 embed.weight');

  // 2. LayerNorms: Sqrt -> Div -> Mul(gamma) -> Add(beta)
  const allLns = [];
  for (const n of nodes) {
    if (n.opType !== 'Sqrt') continue;
    const divN = consumers.get(n.outputs[0])?.[0];
    const mulN = divN ? consumers.get(divN.outputs[0])?.[0] : null;
    const addN = mulN ? consumers.get(mulN.outputs[0])?.[0] : null;
    if (!addN) continue;
    const gName = inits.has(mulN.inputs[1]) ? mulN.inputs[1] : mulN.inputs[0];
    const bName = inits.has(addN.inputs[1]) ? addN.inputs[1] : addN.inputs[0];
    const gamma = asFloat32(inits.get(gName));
    const beta = asFloat32(inits.get(bName));
    allLns.push({ D: gamma.length, gamma, beta, eps: 1e-5 });
  }

  // 3. QuantLinears: MatMulInteger -> Cast -> Mul(scale) -> Add(bias)
  const allQls = [];
  for (const n of nodes) {
    if (n.opType !== 'MatMulInteger') continue;
    const wT = inits.get(n.inputs[1]);
    const zpT = inits.get(n.inputs[3]);
    const castN = consumers.get(n.outputs[0])[0];
    const mulN = consumers.get(castN.outputs[0])[0];
    const scaleMulN = producer.get(mulN.inputs[1]);
    const sName = inits.has(scaleMulN.inputs[1]) ? scaleMulN.inputs[1] : scaleMulN.inputs[0];
    const sT = inits.get(sName);
    const addN = consumers.get(mulN.outputs[0])[0];
    const biasName = inits.has(addN.inputs[0]) ? addN.inputs[0] : addN.inputs[1];
    const biasT = inits.get(biasName);

    const K = wT.dims[0];
    const N = wT.dims[1];
    const zp = scalarUint8(zpT);
    const scale = scalarFloat(sT);
    allQls.push({
      K,
      N,
      weightU8: wT.raw,
      bias: asFloat32(biasT),
      scale255: 255.0 * scale,
      zpNorm: zp / 255.0,
      zp,
    });
  }

  // 4. FSMN depthwise Conv1D weights: transpose [512, 11] -> [11, 512]
  const allFsmn = [];
  for (const n of nodes) {
    if (n.opType !== 'Conv') continue;
    const src = asFloat32(inits.get(n.inputs[1]));
    const dst = new Float32Array(11 * 512);
    for (let c = 0; c < 512; c++) {
      for (let k = 0; k < 11; k++) {
        dst[k * 512 + c] = src[c * 11 + k];
      }
    }
    allFsmn.push(dst);
  }

  if (allLns.length !== 142 || allQls.length !== 281 || allFsmn.length !== 70) {
    throw new Error(`ONNX 拓扑异常: LNs=${allLns.length}, QLs=${allQls.length}, Convs=${allFsmn.length}`);
  }

  const encoders = [];
  for (let i = 0; i < 50; i++) {
    encoders.push({
      norm1: allLns[2 * i],
      norm2: allLns[2 * i + 1],
      qkv: allQls[4 * i],
      out: allQls[4 * i + 1],
      ff1: allQls[4 * i + 2],
      ff2: allQls[4 * i + 3],
      fsmn: allFsmn[i],
      hasAttnResidual: i > 0,
    });
  }
  const afterNorm = allLns[100];
  const tpEncoders = [];
  for (let i = 0; i < 20; i++) {
    tpEncoders.push({
      norm1: allLns[101 + 2 * i],
      norm2: allLns[101 + 2 * i + 1],
      qkv: allQls[4 * (50 + i)],
      out: allQls[4 * (50 + i) + 1],
      ff1: allQls[4 * (50 + i) + 2],
      ff2: allQls[4 * (50 + i) + 3],
      fsmn: allFsmn[50 + i],
      hasAttnResidual: true,
    });
  }
  const tpNorm = allLns[141];
  const ctcLo = allQls[280];

  return { meta, embedWeight, encoders, afterNorm, tpEncoders, tpNorm, ctcLo };
}
