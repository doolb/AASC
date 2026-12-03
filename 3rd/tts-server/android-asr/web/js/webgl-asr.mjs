// 纯 WebGL2 (GLSL ES 3.00 Fragment Shader + MRT 4× 权重复用 + FP16 激活纹理) SenseVoiceSmall ONNX 运行时
// 仅依赖标准 WebGL2 + EXT_color_buffer_float，无需 WebGPU 或 WASM，支持 Worker(OffscreenCanvas) 与主线程。
import { parseSenseVoiceOnnx } from './onnx-loader.mjs';
import { SenseVoiceFrontend, SenseVoiceTokenizer } from './fbank.mjs';

const FULLSCREEN_VS = `#version 300 es
void main() {
  // 无顶点缓冲区全屏三角形 (gl.drawArrays(gl.TRIANGLES, 0, 3))
  vec2 pos = vec2((gl_VertexID == 1) ? 3.0 : -1.0, (gl_VertexID == 2) ? 3.0 : -1.0);
  gl_Position = vec4(pos, 0.0, 1.0);
}
`;

// 所有主激活张量统一采用 TEXTURE_2D_ARRAY(D4, ceil(T/4), 4) 布局：
// 第 t 帧存储在 layer = (t & 3), y = (t >> 2)。
// 这样可以零拷贝直接利用 WebGL2 原生 MRT (drawBuffers 4 附件)，在 QLinear/MHA_PV/FSMN 中一次读权重算 4 帧！

// 1. Embedding prepend (4 tokens) + sqrt(512) scale + Sinusoidal PE (MRT4 -> TEXTURE_2D_ARRAY)
const EMBED_PE_MRT4_FS = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D uXin;   // (140, T_raw) RGBA32F
uniform sampler2D uEmbed; // (140, 16) RGBA32F
uniform int uT;
uniform int uLangId;
uniform int uTextNormId;
layout(location = 0) out vec4 out0;
layout(location = 1) out vec4 out1;
layout(location = 2) out vec4 out2;
layout(location = 3) out vec4 out3;

vec4 computeRow(int d4, int t) {
  if (t >= uT) return vec4(0.0);
  vec4 v;
  if (t == 0) v = texelFetch(uEmbed, ivec2(d4, uLangId), 0);
  else if (t == 1) v = texelFetch(uEmbed, ivec2(d4, 1), 0);
  else if (t == 2) v = texelFetch(uEmbed, ivec2(d4, 2), 0);
  else if (t == 3) v = texelFetch(uEmbed, ivec2(d4, uTextNormId), 0);
  else v = texelFetch(uXin, ivec2(d4, t - 4), 0);

  v *= 22.627416610717773;

  float pos = float(t + 1);
  vec4 pe;
  int base = d4 * 4;
  float k = -9.21034049987793 / 279.0;
  for (int i = 0; i < 4; i++) {
    int d = base + i;
    if (d < 280) pe[i] = sin(pos * exp(k * float(d)));
    else pe[i] = cos(pos * exp(k * float(d - 280)));
  }
  return v + pe;
}

void main() {
  int d4 = int(gl_FragCoord.x);
  int tBase = int(gl_FragCoord.y) << 2;
  out0 = computeRow(d4, tBase + 0);
  out1 = computeRow(d4, tBase + 1);
  out2 = computeRow(d4, tBase + 2);
  out3 = computeRow(d4, tBase + 3);
}
`;

// 2a. LayerNorm Pass 1: 每行计算 (mean, inv_std)，输出 (1, T) RGBA32F（严格 highp 防方差溢出）
const LN_STATS_FS = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2DArray;
uniform sampler2DArray uX; // (D4, T4, 4)
uniform int uD4;
uniform float uInvD;
uniform float uEps;
out vec4 outColor;

void main() {
  int t = int(gl_FragCoord.y);
  int g = t >> 2;
  int l = t & 3;
  float s = 0.0;
  float sq = 0.0;
  for (int d4 = 0; d4 < uD4; d4++) {
    vec4 v = texelFetch(uX, ivec3(d4, g, l), 0);
    s += v.x + v.y + v.z + v.w;
    sq += dot(v, v);
  }
  float mean = s * uInvD;
  float variance = max(sq * uInvD - mean * mean, 0.0);
  float invStd = inversesqrt(variance + uEps);
  outColor = vec4(mean, invStd, 0.0, 0.0);
}
`;

// 2b. LayerNorm Pass 2 (MRT4): 复用 gamma/beta 一次归一化 4 帧 -> TEXTURE_2D_ARRAY
const LN_APPLY_MRT4_FS = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler2DArray;
uniform sampler2DArray uX; // (D4, T4, 4)
uniform sampler2D uStats;  // (1, T) RGBA32F
uniform sampler2D uGB;     // (D4, 2): row 0 = gamma, row 1 = beta
uniform int uT;
layout(location = 0) out vec4 out0;
layout(location = 1) out vec4 out1;
layout(location = 2) out vec4 out2;
layout(location = 3) out vec4 out3;

vec4 applyRow(int d4, int g, int l, int t, vec4 gm, vec4 bt) {
  if (t >= uT) return vec4(0.0);
  vec2 st = texelFetch(uStats, ivec2(0, t), 0).rg;
  vec4 x = texelFetch(uX, ivec3(d4, g, l), 0);
  return (x - st.x) * st.y * gm + bt;
}

void main() {
  int d4 = int(gl_FragCoord.x);
  int g = int(gl_FragCoord.y);
  int tBase = g << 2;
  vec4 gm = texelFetch(uGB, ivec2(d4, 0), 0);
  vec4 bt = texelFetch(uGB, ivec2(d4, 1), 0);
  out0 = applyRow(d4, g, 0, tBase + 0, gm, bt);
  out1 = applyRow(d4, g, 1, tBase + 1, gm, bt);
  out2 = applyRow(d4, g, 2, tBase + 2, gm, bt);
  out3 = applyRow(d4, g, 3, tBase + 3, gm, bt);
}
`;

// 3. Quantized Linear (MRT4 权重复用 ×4 + RGBA8 硬件反量化 + 可选 mediump 乘加 + 融合 Bias/ReLU/残差)
// 每次读 4 个权重 vec4 同时计算 4 帧（layer 0..3），将 224MB 权重显存带宽直接降至 1/4！
function makeQLinearMrt4Fs(useFp16Alu) {
  const mp = useFp16Alu ? 'mediump' : 'highp';
  return `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler2DArray;
uniform sampler2DArray uA;    // (K4, T4, 4) RGBA16F or RGBA32F
uniform sampler2D uW;         // (N4_chunk, K) RGBA8 -> 硬件自动解包为 vec4(0..1)
uniform sampler2D uBias;      // (N4_chunk, 1) RGBA32F
uniform sampler2DArray uRes1; // optional residual 1
uniform sampler2DArray uRes2; // optional residual 2
uniform int uK4;
uniform float uScale255;
uniform float uZpNorm;
uniform int uFlags;           // bit0: relu, bit1: add res1, bit2: add res2
layout(location = 0) out vec4 out0;
layout(location = 1) out vec4 out1;
layout(location = 2) out vec4 out2;
layout(location = 3) out vec4 out3;

vec4 epilogue(vec4 acc, vec4 bias, int n4, int g, int l) {
  vec4 v = acc * uScale255 + bias;
  if ((uFlags & 1) != 0) v = max(v, vec4(0.0));
  if ((uFlags & 2) != 0) v += texelFetch(uRes1, ivec3(n4, g, l), 0);
  if ((uFlags & 4) != 0) v += texelFetch(uRes2, ivec3(n4, g, l), 0);
  return v;
}

void main() {
  int n4 = int(gl_FragCoord.x);
  int g = int(gl_FragCoord.y);

  ${mp} vec4 acc0 = vec4(0.0);
  ${mp} vec4 acc1 = vec4(0.0);
  ${mp} vec4 acc2 = vec4(0.0);
  ${mp} vec4 acc3 = vec4(0.0);
  ${mp} vec4 zp = vec4(uZpNorm);

  for (int k4 = 0; k4 < uK4; k4++) {
    int k = k4 << 2;
    ${mp} vec4 w0 = texelFetch(uW, ivec2(n4, k + 0), 0) - zp;
    ${mp} vec4 w1 = texelFetch(uW, ivec2(n4, k + 1), 0) - zp;
    ${mp} vec4 w2 = texelFetch(uW, ivec2(n4, k + 2), 0) - zp;
    ${mp} vec4 w3 = texelFetch(uW, ivec2(n4, k + 3), 0) - zp;

    ${mp} vec4 a;
    a = texelFetch(uA, ivec3(k4, g, 0), 0);
    acc0 += a.x * w0 + a.y * w1 + a.z * w2 + a.w * w3;

    a = texelFetch(uA, ivec3(k4, g, 1), 0);
    acc1 += a.x * w0 + a.y * w1 + a.z * w2 + a.w * w3;

    a = texelFetch(uA, ivec3(k4, g, 2), 0);
    acc2 += a.x * w0 + a.y * w1 + a.z * w2 + a.w * w3;

    a = texelFetch(uA, ivec3(k4, g, 3), 0);
    acc3 += a.x * w0 + a.y * w1 + a.z * w2 + a.w * w3;
  }

  vec4 bias = texelFetch(uBias, ivec2(n4, 0), 0);
  out0 = epilogue(vec4(acc0), bias, n4, g, 0);
  out1 = epilogue(vec4(acc1), bias, n4, g, 1);
  out2 = epilogue(vec4(acc2), bias, n4, g, 2);
  out3 = epilogue(vec4(acc3), bias, n4, g, 3);
}
`;
}

// 4a. Multi-Head Attention Q * K^T * scale: 输出 (T, 4*T) R32F
const MHA_QK_FS = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2DArray;
uniform sampler2DArray uQkv; // (384, T4, 4)
uniform int uT;
uniform float uScale;
out vec4 outColor;

void main() {
  int t2 = int(gl_FragCoord.x);
  int y = int(gl_FragCoord.y);
  int h = y / uT;
  int t1 = y - h * uT;
  int g1 = t1 >> 2;
  int l1 = t1 & 3;
  int g2 = t2 >> 2;
  int l2 = t2 & 3;
  int qOff = h * 32;
  int kOff = 128 + h * 32;

  float acc = 0.0;
  for (int d = 0; d < 32; d += 4) {
    acc += dot(texelFetch(uQkv, ivec3(qOff + d + 0, g1, l1), 0), texelFetch(uQkv, ivec3(kOff + d + 0, g2, l2), 0));
    acc += dot(texelFetch(uQkv, ivec3(qOff + d + 1, g1, l1), 0), texelFetch(uQkv, ivec3(kOff + d + 1, g2, l2), 0));
    acc += dot(texelFetch(uQkv, ivec3(qOff + d + 2, g1, l1), 0), texelFetch(uQkv, ivec3(kOff + d + 2, g2, l2), 0));
    acc += dot(texelFetch(uQkv, ivec3(qOff + d + 3, g1, l1), 0), texelFetch(uQkv, ivec3(kOff + d + 3, g2, l2), 0));
  }
  outColor = vec4(acc * uScale, 0.0, 0.0, 0.0);
}
`;

// 4b. Softmax Pass 1: 每行 (1, 4*T) 计算 (rowMax, invSum)
const SOFTMAX_STATS_FS = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D uScores; // (T, 4*T) R32F
uniform int uT;
out vec4 outColor;

void main() {
  int y = int(gl_FragCoord.y);
  float rmax = -3.402823466e+38;
  for (int t2 = 0; t2 < uT; t2++) {
    rmax = max(rmax, texelFetch(uScores, ivec2(t2, y), 0).r);
  }
  float rsum = 0.0;
  for (int t2 = 0; t2 < uT; t2++) {
    rsum += exp(texelFetch(uScores, ivec2(t2, y), 0).r - rmax);
  }
  outColor = vec4(rmax, 1.0 / rsum, 0.0, 0.0);
}
`;

// 4c. Multi-Head Attention Softmax(scores) * V (MRT4: 读 1 次 V 同时算 4 个 query 帧!)
const MHA_PV_MRT4_FS = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler2DArray;
uniform sampler2D uScores;   // (T, 4*T) R32F (unnormalized)
uniform sampler2D uRowStats; // (1, 4*T) RGBA32F (r=rowMax, g=invSum)
uniform sampler2DArray uQkv; // (384, T4, 4)
uniform int uT;
layout(location = 0) out vec4 out0;
layout(location = 1) out vec4 out1;
layout(location = 2) out vec4 out2;
layout(location = 3) out vec4 out3;

void main() {
  int c4 = int(gl_FragCoord.x); // 0..127
  int g = int(gl_FragCoord.y);
  int tBase = g << 2;
  int h = c4 >> 5;
  int hBase = h * uT;
  int vCol = 256 + c4;

  int sy0 = hBase + min(tBase + 0, uT - 1);
  int sy1 = hBase + min(tBase + 1, uT - 1);
  int sy2 = hBase + min(tBase + 2, uT - 1);
  int sy3 = hBase + min(tBase + 3, uT - 1);

  vec2 st0 = texelFetch(uRowStats, ivec2(0, sy0), 0).rg;
  vec2 st1 = texelFetch(uRowStats, ivec2(0, sy1), 0).rg;
  vec2 st2 = texelFetch(uRowStats, ivec2(0, sy2), 0).rg;
  vec2 st3 = texelFetch(uRowStats, ivec2(0, sy3), 0).rg;

  vec4 acc0 = vec4(0.0);
  vec4 acc1 = vec4(0.0);
  vec4 acc2 = vec4(0.0);
  vec4 acc3 = vec4(0.0);

  for (int t2 = 0; t2 < uT; t2++) {
    vec4 v = texelFetch(uQkv, ivec3(vCol, t2 >> 2, t2 & 3), 0);
    acc0 += (exp(texelFetch(uScores, ivec2(t2, sy0), 0).r - st0.x) * st0.y) * v;
    acc1 += (exp(texelFetch(uScores, ivec2(t2, sy1), 0).r - st1.x) * st1.y) * v;
    acc2 += (exp(texelFetch(uScores, ivec2(t2, sy2), 0).r - st2.x) * st2.y) * v;
    acc3 += (exp(texelFetch(uScores, ivec2(t2, sy3), 0).r - st3.x) * st3.y) * v;
  }

  out0 = (tBase + 0 < uT) ? acc0 : vec4(0.0);
  out1 = (tBase + 1 < uT) ? acc1 : vec4(0.0);
  out2 = (tBase + 2 < uT) ? acc2 : vec4(0.0);
  out3 = (tBase + 3 < uT) ? acc3 : vec4(0.0);
}
`;

// 5. FSMN depthwise 1D conv (MRT4: 复用 11 个卷积权重同时算 4 个相邻帧!)
const FSMN_MRT4_FS = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler2DArray;
uniform sampler2DArray uQkv; // (384, T4, 4)
uniform sampler2D uW;        // (128, 11) RGBA32F
uniform int uT;
layout(location = 0) out vec4 out0;
layout(location = 1) out vec4 out1;
layout(location = 2) out vec4 out2;
layout(location = 3) out vec4 out3;

void main() {
  int c4 = int(gl_FragCoord.x);
  int g = int(gl_FragCoord.y);
  int tBase = g << 2;
  int vCol = 256 + c4;

  vec4 acc0 = (tBase + 0 < uT) ? texelFetch(uQkv, ivec3(vCol, g, 0), 0) : vec4(0.0);
  vec4 acc1 = (tBase + 1 < uT) ? texelFetch(uQkv, ivec3(vCol, g, 1), 0) : vec4(0.0);
  vec4 acc2 = (tBase + 2 < uT) ? texelFetch(uQkv, ivec3(vCol, g, 2), 0) : vec4(0.0);
  vec4 acc3 = (tBase + 3 < uT) ? texelFetch(uQkv, ivec3(vCol, g, 3), 0) : vec4(0.0);

  for (int k = 0; k < 11; k++) {
    vec4 w = texelFetch(uW, ivec2(c4, k), 0);
    int tt0 = tBase + 0 + k - 5;
    int tt1 = tt0 + 1;
    int tt2 = tt0 + 2;
    int tt3 = tt0 + 3;
    if (tt0 >= 0 && tt0 < uT) acc0 += texelFetch(uQkv, ivec3(vCol, tt0 >> 2, tt0 & 3), 0) * w;
    if (tt1 >= 0 && tt1 < uT) acc1 += texelFetch(uQkv, ivec3(vCol, tt1 >> 2, tt1 & 3), 0) * w;
    if (tt2 >= 0 && tt2 < uT) acc2 += texelFetch(uQkv, ivec3(vCol, tt2 >> 2, tt2 & 3), 0) * w;
    if (tt3 >= 0 && tt3 < uT) acc3 += texelFetch(uQkv, ivec3(vCol, tt3 >> 2, tt3 & 3), 0) * w;
  }

  out0 = (tBase + 0 < uT) ? acc0 : vec4(0.0);
  out1 = (tBase + 1 < uT) ? acc1 : vec4(0.0);
  out2 = (tBase + 2 < uT) ? acc2 : vec4(0.0);
  out3 = (tBase + 3 < uT) ? acc3 : vec4(0.0);
}
`;

const COPY_MRT4_FS = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2DArray;
uniform sampler2DArray uSrc;
layout(location = 0) out vec4 out0;
layout(location = 1) out vec4 out1;
layout(location = 2) out vec4 out2;
layout(location = 3) out vec4 out3;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  out0 = texelFetch(uSrc, ivec3(p, 0), 0);
  out1 = texelFetch(uSrc, ivec3(p, 1), 0);
  out2 = texelFetch(uSrc, ivec3(p, 2), 0);
  out3 = texelFetch(uSrc, ivec3(p, 3), 0);
}
`;

// 6. GPU CTC Argmax: 扫描当前 logits 块 (TEXTURE_2D_ARRAY) 并合并历史最优；(lo, hi) 拆存 16-bit ID
const CTC_ARGMAX_FS = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler2DArray;
uniform sampler2DArray uLogits; // (chunkN4, T4, 4)
uniform sampler2D uPrev;        // (1, T) RGBA32F (r=id_lo, g=id_hi, b=bestVal)
uniform int uColOffset;
uniform int uChunkN4;
uniform int uVocabSize;
uniform int uHasPrev;
out vec4 outColor;

void main() {
  int t = int(gl_FragCoord.y);
  int g = t >> 2;
  int l = t & 3;
  int bestId = 0;
  float bestVal = -3.402823466e+38;
  if (uHasPrev != 0) {
    vec3 prev = texelFetch(uPrev, ivec2(0, t), 0).rgb;
    bestId = int(floor(prev.x + 0.5)) + (int(floor(prev.y + 0.5)) << 8);
    bestVal = prev.z;
  }
  for (int x = 0; x < uChunkN4; x++) {
    vec4 v = texelFetch(uLogits, ivec3(x, g, l), 0);
    int base = uColOffset + (x << 2);
    if (base < uVocabSize && v.x > bestVal) { bestVal = v.x; bestId = base; }
    if (base + 1 < uVocabSize && v.y > bestVal) { bestVal = v.y; bestId = base + 1; }
    if (base + 2 < uVocabSize && v.z > bestVal) { bestVal = v.z; bestId = base + 2; }
    if (base + 3 < uVocabSize && v.w > bestVal) { bestVal = v.w; bestId = base + 3; }
  }
  outColor = vec4(float(bestId & 255), float(bestId >> 8), bestVal, 0.0);
}
`;

function compileProgram(gl, vsSrc, fsSrc) {
  const compile = (type, src) => {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(sh);
      gl.deleteShader(sh);
      throw new Error(`Shader 编译失败: ${log}`);
    }
    return sh;
  };
  const vs = compile(gl.VERTEX_SHADER, vsSrc);
  const fs = compile(gl.FRAGMENT_SHADER, fsSrc);
  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog);
    gl.deleteProgram(prog);
    throw new Error(`Program 链接失败: ${log}`);
  }
  const u = {};
  const count = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < count; i++) {
    const info = gl.getActiveUniform(prog, i);
    if (info) u[info.name] = gl.getUniformLocation(prog, info.name);
  }
  return { prog, u };
}

function createTex2D(gl, width, height, internalFormat, format, type, data = null) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, width, height, 0, format, type, data);
  return tex;
}

function createTex2DArray(gl, width, height, depth, internalFormat, format, type) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, internalFormat, width, height, depth, 0, format, type, null);
  return tex;
}

export class WebGLSenseVoiceRuntime {
  constructor() {
    this.gl = null;
    this.canvas = null;
    this.renderer = 'WebGL2';
    this.optLabel = 'MRT4+FP32';
    this.useFp16 = false;
    this.maxTexSize = 4096;
    this.programs = null;
    this.fbo = null;
    this.fboMrt4 = null;
    this.mrt4Buffers = null;
    this.vao = null;
    this.dummyTexArr = null;
    this.frontend = null;
    this.tokenizer = null;
    this.gpuModel = null;
    this.act = null;
    this.actCapT = 0;
    this.texturesToFree = [];
    this._boundUnits = [];
  }

  _probeFp16Mrt4(gl) {
    const testTex = createTex2DArray(gl, 1, 1, 4, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboMrt4);
    for (let i = 0; i < 4; i++) {
      gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, testTex, 0, i);
    }
    gl.drawBuffers(this.mrt4Buffers);
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    for (let i = 0; i < 4; i++) {
      gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, null, 0, 0);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteTexture(testTex);
    return status === gl.FRAMEBUFFER_COMPLETE;
  }

  initContext(options = {}) {
    if (this.gl) return;
    const canvas = typeof OffscreenCanvas !== 'undefined'
      ? new OffscreenCanvas(1, 1)
      : document.createElement('canvas');
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('浏览器不支持 WebGL2');
    if (!gl.getExtension('EXT_color_buffer_float')) {
      throw new Error('当前 GPU 不支持 WebGL2 EXT_color_buffer_float');
    }
    gl.getExtension('EXT_color_buffer_half_float');
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    if (dbg) {
      this.renderer = gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || 'WebGL2';
    }
    this.maxTexSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    this.canvas = canvas;
    this.gl = gl;
    this.fbo = gl.createFramebuffer();
    this.fboMrt4 = gl.createFramebuffer();
    this.mrt4Buffers = [
      gl.COLOR_ATTACHMENT0,
      gl.COLOR_ATTACHMENT1,
      gl.COLOR_ATTACHMENT2,
      gl.COLOR_ATTACHMENT3,
    ];
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);

    const allowFp16 = options.allowFp16 !== false;
    this.useFp16 = allowFp16 && this._probeFp16Mrt4(gl);
    const actFmt = this.useFp16 ? gl.RGBA16F : gl.RGBA32F;
    const actType = this.useFp16 ? gl.HALF_FLOAT : gl.FLOAT;
    this.optLabel = this.useFp16 ? 'MRT4+FP16' : 'MRT4+FP32';

    this.dummyTexArr = createTex2DArray(gl, 1, 1, 4, actFmt, gl.RGBA, actType);

    this.programs = {
      embedPe: compileProgram(gl, FULLSCREEN_VS, EMBED_PE_MRT4_FS),
      lnStats: compileProgram(gl, FULLSCREEN_VS, LN_STATS_FS),
      lnApply: compileProgram(gl, FULLSCREEN_VS, LN_APPLY_MRT4_FS),
      qlinear: compileProgram(gl, FULLSCREEN_VS, makeQLinearMrt4Fs(this.useFp16)),
      mhaQk: compileProgram(gl, FULLSCREEN_VS, MHA_QK_FS),
      smStats: compileProgram(gl, FULLSCREEN_VS, SOFTMAX_STATS_FS),
      mhaPv: compileProgram(gl, FULLSCREEN_VS, MHA_PV_MRT4_FS),
      fsmn: compileProgram(gl, FULLSCREEN_VS, FSMN_MRT4_FS),
      copy: compileProgram(gl, FULLSCREEN_VS, COPY_MRT4_FS),
      ctcArgmax: compileProgram(gl, FULLSCREEN_VS, CTC_ARGMAX_FS),
    };
  }

  _trackTex(tex) {
    this.texturesToFree.push(tex);
    return tex;
  }

  _uploadLayerNorm(ln) {
    const gl = this.gl;
    const D4 = ln.D >> 2;
    const packed = new Float32Array(D4 * 4 * 2);
    packed.set(ln.gamma, 0);
    packed.set(ln.beta, D4 * 4);
    return {
      D: ln.D,
      D4,
      invD: 1.0 / ln.D,
      eps: ln.eps,
      gbTex: this._trackTex(createTex2D(gl, D4, 2, gl.RGBA32F, gl.RGBA, gl.FLOAT, packed)),
    };
  }

  _uploadQLinear(ql) {
    const gl = this.gl;
    const K = ql.K;
    const N = ql.N;
    const N4 = Math.ceil(N / 4);
    const maxW = Math.min(N4, this.maxTexSize);
    const chunks = [];

    if (N4 <= maxW && N % 4 === 0) {
      // 零拷贝直接将 uint8 权重上传为 RGBA8 纹理！
      const wTex = this._trackTex(createTex2D(gl, N4, K, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, ql.weightU8));
      const bTex = this._trackTex(createTex2D(gl, N4, 1, gl.RGBA32F, gl.RGBA, gl.FLOAT, ql.bias));
      chunks.push({ colOffset: 0, n4: N4, wTex, bTex });
    } else {
      for (let off4 = 0; off4 < N4; off4 += maxW) {
        const curN4 = Math.min(maxW, N4 - off4);
        const colStart = off4 * 4;
        const chunkW = new Uint8Array(K * curN4 * 4);
        chunkW.fill(ql.zp);
        const validCols = Math.min(curN4 * 4, N - colStart);
        for (let k = 0; k < K; k++) {
          const srcOff = k * N + colStart;
          chunkW.set(ql.weightU8.subarray(srcOff, srcOff + validCols), k * curN4 * 4);
        }
        const chunkB = new Float32Array(curN4 * 4);
        chunkB.set(ql.bias.subarray(colStart, colStart + validCols), 0);
        const wTex = this._trackTex(createTex2D(gl, curN4, K, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, chunkW));
        const bTex = this._trackTex(createTex2D(gl, curN4, 1, gl.RGBA32F, gl.RGBA, gl.FLOAT, chunkB));
        chunks.push({ colOffset: colStart, n4: curN4, wTex, bTex });
      }
    }

    return { K, K4: K >> 2, N, N4, scale255: ql.scale255, zpNorm: ql.zpNorm, chunks };
  }

  load(onnxArrayBuffer, tokensText) {
    this.initContext();
    const gl = this.gl;
    const t0 = performance.now();
    const parsed = parseSenseVoiceOnnx(onnxArrayBuffer);
    const t1 = performance.now();

    this.frontend = new SenseVoiceFrontend(parsed.meta);
    this.tokenizer = new SenseVoiceTokenizer(tokensText);

    const embedTex = this._trackTex(createTex2D(gl, 140, 16, gl.RGBA32F, gl.RGBA, gl.FLOAT, parsed.embedWeight));
    const uploadLayer = (L) => ({
      norm1: this._uploadLayerNorm(L.norm1),
      qkv: this._uploadQLinear(L.qkv),
      fsmnTex: this._trackTex(createTex2D(gl, 128, 11, gl.RGBA32F, gl.RGBA, gl.FLOAT, L.fsmn)),
      out: this._uploadQLinear(L.out),
      hasAttnResidual: L.hasAttnResidual,
      norm2: this._uploadLayerNorm(L.norm2),
      ff1: this._uploadQLinear(L.ff1),
      ff2: this._uploadQLinear(L.ff2),
    });

    const encoders = parsed.encoders.map(uploadLayer);
    const afterNorm = this._uploadLayerNorm(parsed.afterNorm);
    const tpEncoders = parsed.tpEncoders.map(uploadLayer);
    const tpNorm = this._uploadLayerNorm(parsed.tpNorm);
    const ctcLo = this._uploadQLinear(parsed.ctcLo);

    this.gpuModel = { embedTex, encoders, afterNorm, tpEncoders, tpNorm, ctcLo };
    this._ensureActCapacity(256);
    gl.finish();
    const t2 = performance.now();

    return {
      renderer: this.renderer,
      optLabel: this.optLabel,
      useFp16: this.useFp16,
      maxTexSize: this.maxTexSize,
      parseMs: t1 - t0,
      uploadMs: t2 - t1,
      totalLoadMs: t2 - t0,
    };
  }

  _ensureActCapacity(needT) {
    if (this.act && needT <= this.actCapT) return;
    const gl = this.gl;
    if (this.act) {
      for (const tex of Object.values(this.act)) gl.deleteTexture(tex);
    }
    const cap = Math.max(needT, 256);
    const cap4 = Math.ceil(cap / 4);
    const maxLogitW = this.gpuModel.ctcLo.chunks[0].n4;
    const actFmt = this.useFp16 ? gl.RGBA16F : gl.RGBA32F;
    const actType = this.useFp16 ? gl.HALF_FLOAT : gl.FLOAT;

    this.act = {
      xin: createTex2D(gl, 140, cap, gl.RGBA32F, gl.RGBA, gl.FLOAT),
      x: createTex2DArray(gl, 140, cap4, 4, actFmt, gl.RGBA, actType),
      x2: createTex2DArray(gl, 128, cap4, 4, actFmt, gl.RGBA, actType),
      h: createTex2DArray(gl, 140, cap4, 4, actFmt, gl.RGBA, actType),
      lnStats: createTex2D(gl, 1, cap, gl.RGBA32F, gl.RGBA, gl.FLOAT),
      qkv: createTex2DArray(gl, 384, cap4, 4, actFmt, gl.RGBA, actType),
      scores: createTex2D(gl, cap, 4 * cap, gl.R32F, gl.RED, gl.FLOAT),
      rowStats: createTex2D(gl, 1, 4 * cap, gl.RGBA32F, gl.RGBA, gl.FLOAT),
      ctx: createTex2DArray(gl, 128, cap4, 4, actFmt, gl.RGBA, actType),
      fsmn: createTex2DArray(gl, 128, cap4, 4, actFmt, gl.RGBA, actType),
      ff1: createTex2DArray(gl, 512, cap4, 4, actFmt, gl.RGBA, actType),
      logits: createTex2DArray(gl, maxLogitW, cap4, 4, actFmt, gl.RGBA, actType),
      argmaxA: createTex2D(gl, 1, cap, gl.RGBA32F, gl.RGBA, gl.FLOAT),
      argmaxB: createTex2D(gl, 1, cap, gl.RGBA32F, gl.RGBA, gl.FLOAT),
    };
    this.actCapT = cap;
  }

  _bindTex2D(unit, tex) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    this._boundUnits.push([unit, gl.TEXTURE_2D]);
  }

  _bindTexArr(unit, tex) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
    this._boundUnits.push([unit, gl.TEXTURE_2D_ARRAY]);
  }

  _unbindAll() {
    const gl = this.gl;
    for (let i = 0; i < this._boundUnits.length; i++) {
      const [unit, target] = this._boundUnits[i];
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(target, null);
    }
    this._boundUnits.length = 0;
  }

  _drawTo2D(outTex, width, height) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, outTex, 0);
    gl.viewport(0, 0, width, height);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this._unbindAll();
  }

  _drawToMRT4(outTexArr, width, height) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboMrt4);
    gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, outTexArr, 0, 0);
    gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, outTexArr, 0, 1);
    gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT2, outTexArr, 0, 2);
    gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT3, outTexArr, 0, 3);
    gl.drawBuffers(this.mrt4Buffers);
    gl.viewport(0, 0, width, height);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this._unbindAll();
  }

  _runLayerNorm(inTexArr, outTexArr, T, T4, ln) {
    const gl = this.gl;
    const { lnStats, lnApply } = this.programs;
    // Pass 1: stats (1, T) RGBA32F
    gl.useProgram(lnStats.prog);
    this._bindTexArr(0, inTexArr);
    gl.uniform1i(lnStats.u.uX, 0);
    gl.uniform1i(lnStats.u.uD4, ln.D4);
    gl.uniform1f(lnStats.u.uInvD, ln.invD);
    gl.uniform1f(lnStats.u.uEps, ln.eps);
    this._drawTo2D(this.act.lnStats, 1, T);

    // Pass 2: normalize (D4, T4, 4) MRT4
    gl.useProgram(lnApply.prog);
    this._bindTexArr(0, inTexArr);
    this._bindTex2D(1, this.act.lnStats);
    this._bindTex2D(2, ln.gbTex);
    gl.uniform1i(lnApply.u.uX, 0);
    gl.uniform1i(lnApply.u.uStats, 1);
    gl.uniform1i(lnApply.u.uGB, 2);
    gl.uniform1i(lnApply.u.uT, T);
    this._drawToMRT4(outTexArr, ln.D4, T4);
  }

  _runQLinearChunk(inTexArr, outTexArr, T4, ql, chunk, flags, res1TexArr = null, res2TexArr = null) {
    const gl = this.gl;
    const p = this.programs.qlinear;
    gl.useProgram(p.prog);
    this._bindTexArr(0, inTexArr);
    this._bindTex2D(1, chunk.wTex);
    this._bindTex2D(2, chunk.bTex);
    this._bindTexArr(3, res1TexArr || this.dummyTexArr);
    this._bindTexArr(4, res2TexArr || this.dummyTexArr);
    gl.uniform1i(p.u.uA, 0);
    gl.uniform1i(p.u.uW, 1);
    gl.uniform1i(p.u.uBias, 2);
    gl.uniform1i(p.u.uRes1, 3);
    gl.uniform1i(p.u.uRes2, 4);
    gl.uniform1i(p.u.uK4, ql.K4);
    gl.uniform1f(p.u.uScale255, ql.scale255);
    gl.uniform1f(p.u.uZpNorm, ql.zpNorm);
    gl.uniform1i(p.u.uFlags, flags);
    this._drawToMRT4(outTexArr, chunk.n4, T4);
  }

  _runSanmLayer(L, T, T4, xTexArr) {
    const gl = this.gl;
    const a = this.act;
    const { mhaQk, smStats, mhaPv, fsmn } = this.programs;

    // 1. norm1: x -> h
    this._runLayerNorm(xTexArr, a.h, T, T4, L.norm1);

    // 2. qkv: h -> qkv (MRT4)
    this._runQLinearChunk(a.h, a.qkv, T4, L.qkv, L.qkv.chunks[0], 0);

    // 3. MHA Q*K^T: qkv -> scores (T, 4*T)
    gl.useProgram(mhaQk.prog);
    this._bindTexArr(0, a.qkv);
    gl.uniform1i(mhaQk.u.uQkv, 0);
    gl.uniform1i(mhaQk.u.uT, T);
    gl.uniform1f(mhaQk.u.uScale, 0.0883883461356163);
    this._drawTo2D(a.scores, T, 4 * T);

    // 4. Softmax stats: scores -> rowStats (1, 4*T)
    gl.useProgram(smStats.prog);
    this._bindTex2D(0, a.scores);
    gl.uniform1i(smStats.u.uScores, 0);
    gl.uniform1i(smStats.u.uT, T);
    this._drawTo2D(a.rowStats, 1, 4 * T);

    // 5. MHA Softmax(scores)*V: -> ctx (128, T4, 4) MRT4
    gl.useProgram(mhaPv.prog);
    this._bindTex2D(0, a.scores);
    this._bindTex2D(1, a.rowStats);
    this._bindTexArr(2, a.qkv);
    gl.uniform1i(mhaPv.u.uScores, 0);
    gl.uniform1i(mhaPv.u.uRowStats, 1);
    gl.uniform1i(mhaPv.u.uQkv, 2);
    gl.uniform1i(mhaPv.u.uT, T);
    this._drawToMRT4(a.ctx, 128, T4);

    // 6. FSMN depthwise conv: qkv -> fsmn (128, T4, 4) MRT4
    gl.useProgram(fsmn.prog);
    this._bindTexArr(0, a.qkv);
    this._bindTex2D(1, L.fsmnTex);
    gl.uniform1i(fsmn.u.uQkv, 0);
    gl.uniform1i(fsmn.u.uW, 1);
    gl.uniform1i(fsmn.u.uT, T);
    this._drawToMRT4(a.fsmn, 128, T4);

    // 7. linear_out + fsmn (+ x residual): ctx -> x2 (MRT4)
    const outFlags = L.hasAttnResidual ? 6 : 2;
    this._runQLinearChunk(a.ctx, a.x2, T4, L.out, L.out.chunks[0], outFlags, a.fsmn, xTexArr);

    // 8. norm2: x2 -> h
    this._runLayerNorm(a.x2, a.h, T, T4, L.norm2);

    // 9. ff1 + ReLU: h -> ff1 (MRT4)
    this._runQLinearChunk(a.h, a.ff1, T4, L.ff1, L.ff1.chunks[0], 1);

    // 10. ff2 + residual x2: ff1 -> x (MRT4)
    this._runQLinearChunk(a.ff1, xTexArr, T4, L.ff2, L.ff2.chunks[0], 2, a.x2);
  }

  runFeatures(features, Traw, langId = 0, textNormId = 14) {
    const gl = this.gl;
    const T = Traw + 4;
    const T4 = Math.ceil(T / 4);
    this._ensureActCapacity(T);
    const a = this.act;
    const m = this.gpuModel;

    // Upload input features [Traw, 560] -> RGBA32F (140, Traw)
    gl.bindTexture(gl.TEXTURE_2D, a.xin);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 140, Traw, gl.RGBA, gl.FLOAT, features);

    // 0. Embed + PE: xin -> x (140, T4, 4) MRT4
    const ep = this.programs.embedPe;
    gl.useProgram(ep.prog);
    this._bindTex2D(0, a.xin);
    this._bindTex2D(1, m.embedTex);
    gl.uniform1i(ep.u.uXin, 0);
    gl.uniform1i(ep.u.uEmbed, 1);
    gl.uniform1i(ep.u.uT, T);
    gl.uniform1i(ep.u.uLangId, langId);
    gl.uniform1i(ep.u.uTextNormId, textNormId);
    this._drawToMRT4(a.x, 140, T4);

    // 1. 50 encoder layers (output in a.x)
    for (let i = 0; i < m.encoders.length; i++) {
      this._runSanmLayer(m.encoders[i], T, T4, a.x);
    }

    // 2. after_norm: a.x -> a.x2, 再拷贝回 a.x
    this._runLayerNorm(a.x, a.x2, T, T4, m.afterNorm);
    const cp = this.programs.copy;
    gl.useProgram(cp.prog);
    this._bindTexArr(0, a.x2);
    gl.uniform1i(cp.u.uSrc, 0);
    this._drawToMRT4(a.x, 128, T4);

    // 3. 20 tp_encoder layers
    for (let i = 0; i < m.tpEncoders.length; i++) {
      this._runSanmLayer(m.tpEncoders[i], T, T4, a.x);
    }

    // 4. tp_norm: a.x -> a.h
    this._runLayerNorm(a.x, a.h, T, T4, m.tpNorm);

    // 5. ctc_lo (MRT4) + GPU Argmax
    const argProg = this.programs.ctcArgmax;
    let curArgOut = a.argmaxA;
    let prevArg = a.argmaxB;
    for (let ci = 0; ci < m.ctcLo.chunks.length; ci++) {
      const ch = m.ctcLo.chunks[ci];
      this._runQLinearChunk(a.h, a.logits, T4, m.ctcLo, ch, 0);
      gl.useProgram(argProg.prog);
      this._bindTexArr(0, a.logits);
      this._bindTex2D(1, prevArg);
      gl.uniform1i(argProg.u.uLogits, 0);
      gl.uniform1i(argProg.u.uPrev, 1);
      gl.uniform1i(argProg.u.uColOffset, ch.colOffset);
      gl.uniform1i(argProg.u.uChunkN4, ch.n4);
      gl.uniform1i(argProg.u.uVocabSize, m.ctcLo.N);
      gl.uniform1i(argProg.u.uHasPrev, ci > 0 ? 1 : 0);
      this._drawTo2D(curArgOut, 1, T);
      const tmp = prevArg; prevArg = curArgOut; curArgOut = tmp;
    }

    // 只读回 (1, T) RGBA32F (< 2 KB)
    const argData = new Float32Array(T * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, prevArg, 0);
    gl.readPixels(0, 0, 1, T, gl.RGBA, gl.FLOAT, argData);

    const ids = new Int32Array(T);
    for (let t = 0; t < T; t++) {
      ids[t] = Math.round(argData[t * 4]) + (Math.round(argData[t * 4 + 1]) << 8);
    }
    return ids;
  }

  recognize(samples, language = 'auto', useItn = true) {
    const t0 = performance.now();
    const { features, T } = this.frontend.compute(samples);
    const t1 = performance.now();
    if (T === 0) return { text: '', fbankMs: t1 - t0, inferMs: 0, T: 0 };
    const langId = this.frontend.resolveLanguage(language);
    const tnId = this.frontend.resolveTextNorm(useItn);
    const ids = this.runFeatures(features, T, langId, tnId);
    const t2 = performance.now();
    const text = this.tokenizer.decodeIds(ids);
    return { text, fbankMs: t1 - t0, inferMs: t2 - t1, T, ids };
  }

  dispose() {
    const gl = this.gl;
    if (!gl) return;
    for (const tex of this.texturesToFree) gl.deleteTexture(tex);
    this.texturesToFree = [];
    if (this.act) {
      for (const tex of Object.values(this.act)) gl.deleteTexture(tex);
      this.act = null;
    }
    if (this.dummyTexArr) gl.deleteTexture(this.dummyTexArr);
    if (this.fbo) gl.deleteFramebuffer(this.fbo);
    if (this.fboMrt4) gl.deleteFramebuffer(this.fboMrt4);
    if (this.vao) gl.deleteVertexArray(this.vao);
    if (this.programs) {
      for (const p of Object.values(this.programs)) gl.deleteProgram(p.prog);
    }
    this.gl = null;
  }
}
