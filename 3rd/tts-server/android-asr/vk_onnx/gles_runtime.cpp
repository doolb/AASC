#include "gles_runtime.h"

#if defined(__ANDROID__) || defined(ENABLE_GLES)

#include <cstdio>
#include <cstring>
#include <cmath>
#include <algorithm>

#ifndef EGL_OPENGL_ES3_BIT
#define EGL_OPENGL_ES3_BIT 0x0040
#endif

namespace {

struct EglScope {
    EGLDisplay dpy;
    EGLSurface surf;
    EGLContext ctx;
    EGLDisplay previous_display = eglGetCurrentDisplay();
    EGLSurface previous_draw = eglGetCurrentSurface(EGL_DRAW);
    EGLSurface previous_read = eglGetCurrentSurface(EGL_READ);
    EGLContext previous_context = eglGetCurrentContext();
    bool ok = false;
    EglScope(EGLDisplay d, EGLSurface s, EGLContext c) : dpy(d), surf(s), ctx(c) {
        if (dpy != EGL_NO_DISPLAY && ctx != EGL_NO_CONTEXT) {
            ok = (eglMakeCurrent(dpy, surf, surf, ctx) == EGL_TRUE);
        }
    }
    ~EglScope() {
        if (ok) {
            // 推理可与WebView及其他GPU引擎共存，退出时恢复调用线程原有上下文。
            if (previous_display != EGL_NO_DISPLAY && previous_context != EGL_NO_CONTEXT) {
                eglMakeCurrent(previous_display, previous_draw, previous_read, previous_context);
            } else {
                eglMakeCurrent(dpy, EGL_NO_SURFACE, EGL_NO_SURFACE, EGL_NO_CONTEXT);
            }
        }
    }
};

const char* FULLSCREEN_VS = R"(#version 300 es
void main() {
  vec2 pos = vec2((gl_VertexID == 1) ? 3.0 : -1.0, (gl_VertexID == 2) ? 3.0 : -1.0);
  gl_Position = vec4(pos, 0.0, 1.0);
}
)";

const char* EMBED_PE_MRT4_FS = R"(#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D uXin;
uniform sampler2D uEmbed;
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
)";

const char* LN_STATS_FS = R"(#version 300 es
precision highp float;
precision highp int;
precision highp sampler2DArray;
uniform sampler2DArray uX;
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
)";

const char* LN_APPLY_MRT4_FS = R"(#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler2DArray;
uniform sampler2DArray uX;
uniform sampler2D uStats;
uniform sampler2D uGB;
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
)";

const char* QLINEAR_MRT4_FP16_FS = R"(#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler2DArray;
uniform sampler2DArray uA;
uniform sampler2D uW;
uniform sampler2D uBias;
uniform sampler2DArray uRes1;
uniform sampler2DArray uRes2;
uniform int uK4;
uniform float uScale255;
uniform float uZpNorm;
uniform int uFlags;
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
  mediump vec4 acc0 = vec4(0.0);
  mediump vec4 acc1 = vec4(0.0);
  mediump vec4 acc2 = vec4(0.0);
  mediump vec4 acc3 = vec4(0.0);
  mediump vec4 zp = vec4(uZpNorm);

  for (int k4 = 0; k4 < uK4; k4++) {
    int k = k4 << 2;
    mediump vec4 w0 = texelFetch(uW, ivec2(n4, k + 0), 0) - zp;
    mediump vec4 w1 = texelFetch(uW, ivec2(n4, k + 1), 0) - zp;
    mediump vec4 w2 = texelFetch(uW, ivec2(n4, k + 2), 0) - zp;
    mediump vec4 w3 = texelFetch(uW, ivec2(n4, k + 3), 0) - zp;

    mediump vec4 a;
    a = texelFetch(uA, ivec3(k4, g, 0), 0); acc0 += a.x * w0 + a.y * w1 + a.z * w2 + a.w * w3;
    a = texelFetch(uA, ivec3(k4, g, 1), 0); acc1 += a.x * w0 + a.y * w1 + a.z * w2 + a.w * w3;
    a = texelFetch(uA, ivec3(k4, g, 2), 0); acc2 += a.x * w0 + a.y * w1 + a.z * w2 + a.w * w3;
    a = texelFetch(uA, ivec3(k4, g, 3), 0); acc3 += a.x * w0 + a.y * w1 + a.z * w2 + a.w * w3;
  }

  vec4 bias = texelFetch(uBias, ivec2(n4, 0), 0);
  out0 = epilogue(vec4(acc0), bias, n4, g, 0);
  out1 = epilogue(vec4(acc1), bias, n4, g, 1);
  out2 = epilogue(vec4(acc2), bias, n4, g, 2);
  out3 = epilogue(vec4(acc3), bias, n4, g, 3);
}
)";

const char* QLINEAR_MRT4_FP32_FS = R"(#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler2DArray;
uniform sampler2DArray uA;
uniform sampler2D uW;
uniform sampler2D uBias;
uniform sampler2DArray uRes1;
uniform sampler2DArray uRes2;
uniform int uK4;
uniform float uScale255;
uniform float uZpNorm;
uniform int uFlags;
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
  vec4 acc0 = vec4(0.0), acc1 = vec4(0.0), acc2 = vec4(0.0), acc3 = vec4(0.0);
  vec4 zp = vec4(uZpNorm);

  for (int k4 = 0; k4 < uK4; k4++) {
    int k = k4 << 2;
    vec4 w0 = texelFetch(uW, ivec2(n4, k + 0), 0) - zp;
    vec4 w1 = texelFetch(uW, ivec2(n4, k + 1), 0) - zp;
    vec4 w2 = texelFetch(uW, ivec2(n4, k + 2), 0) - zp;
    vec4 w3 = texelFetch(uW, ivec2(n4, k + 3), 0) - zp;

    vec4 a;
    a = texelFetch(uA, ivec3(k4, g, 0), 0); acc0 += a.x * w0 + a.y * w1 + a.z * w2 + a.w * w3;
    a = texelFetch(uA, ivec3(k4, g, 1), 0); acc1 += a.x * w0 + a.y * w1 + a.z * w2 + a.w * w3;
    a = texelFetch(uA, ivec3(k4, g, 2), 0); acc2 += a.x * w0 + a.y * w1 + a.z * w2 + a.w * w3;
    a = texelFetch(uA, ivec3(k4, g, 3), 0); acc3 += a.x * w0 + a.y * w1 + a.z * w2 + a.w * w3;
  }

  vec4 bias = texelFetch(uBias, ivec2(n4, 0), 0);
  out0 = epilogue(acc0, bias, n4, g, 0);
  out1 = epilogue(acc1, bias, n4, g, 1);
  out2 = epilogue(acc2, bias, n4, g, 2);
  out3 = epilogue(acc3, bias, n4, g, 3);
}
)";

const char* MHA_QK_FS = R"(#version 300 es
precision highp float;
precision highp int;
precision highp sampler2DArray;
uniform sampler2DArray uQkv;
uniform int uT;
uniform float uScale;
out vec4 outColor;

void main() {
  int t2 = int(gl_FragCoord.x);
  int y = int(gl_FragCoord.y);
  int h = y / uT;
  int t1 = y - h * uT;
  int g1 = t1 >> 2, l1 = t1 & 3;
  int g2 = t2 >> 2, l2 = t2 & 3;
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
)";

const char* SOFTMAX_STATS_FS = R"(#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D uScores;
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
)";

const char* MHA_PV_MRT4_FS = R"(#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler2DArray;
uniform sampler2D uScores;
uniform sampler2D uRowStats;
uniform sampler2DArray uQkv;
uniform int uT;
layout(location = 0) out vec4 out0;
layout(location = 1) out vec4 out1;
layout(location = 2) out vec4 out2;
layout(location = 3) out vec4 out3;

void main() {
  int c4 = int(gl_FragCoord.x);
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
  vec4 acc0 = vec4(0.0), acc1 = vec4(0.0), acc2 = vec4(0.0), acc3 = vec4(0.0);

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
)";

const char* FSMN_MRT4_FS = R"(#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler2DArray;
uniform sampler2DArray uQkv;
uniform sampler2D uW;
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
    int tt0 = tBase + k - 5;
    if (tt0 + 0 >= 0 && tt0 + 0 < uT) acc0 += texelFetch(uQkv, ivec3(vCol, (tt0 + 0) >> 2, (tt0 + 0) & 3), 0) * w;
    if (tt0 + 1 >= 0 && tt0 + 1 < uT) acc1 += texelFetch(uQkv, ivec3(vCol, (tt0 + 1) >> 2, (tt0 + 1) & 3), 0) * w;
    if (tt0 + 2 >= 0 && tt0 + 2 < uT) acc2 += texelFetch(uQkv, ivec3(vCol, (tt0 + 2) >> 2, (tt0 + 2) & 3), 0) * w;
    if (tt0 + 3 >= 0 && tt0 + 3 < uT) acc3 += texelFetch(uQkv, ivec3(vCol, (tt0 + 3) >> 2, (tt0 + 3) & 3), 0) * w;
  }

  out0 = (tBase + 0 < uT) ? acc0 : vec4(0.0);
  out1 = (tBase + 1 < uT) ? acc1 : vec4(0.0);
  out2 = (tBase + 2 < uT) ? acc2 : vec4(0.0);
  out3 = (tBase + 3 < uT) ? acc3 : vec4(0.0);
}
)";

const char* COPY_MRT4_FS = R"(#version 300 es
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
)";

const char* CTC_ARGMAX_FS = R"(#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler2DArray;
uniform sampler2DArray uLogits;
uniform sampler2D uPrev;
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
)";

} // namespace

GlesSenseVoiceRuntime::~GlesSenseVoiceRuntime() {
    destroy();
}

bool GlesSenseVoiceRuntime::compile_program(const char* vs_src, const char* fs_src, GlProg& out) {
    auto compile = [](GLenum type, const char* src) -> GLuint {
        GLuint sh = glCreateShader(type);
        glShaderSource(sh, 1, &src, nullptr);
        glCompileShader(sh);
        GLint ok = 0;
        glGetShaderiv(sh, GL_COMPILE_STATUS, &ok);
        if (!ok) {
            char log[1024];
            glGetShaderInfoLog(sh, sizeof(log), nullptr, log);
            fprintf(stderr, "GLES shader compile error: %s\n", log);
            glDeleteShader(sh);
            return 0;
        }
        return sh;
    };
    GLuint vs = compile(GL_VERTEX_SHADER, vs_src);
    GLuint fs = compile(GL_FRAGMENT_SHADER, fs_src);
    if (!vs || !fs) {
        if (vs) glDeleteShader(vs);
        if (fs) glDeleteShader(fs);
        return false;
    }
    GLuint prog = glCreateProgram();
    glAttachShader(prog, vs);
    glAttachShader(prog, fs);
    glLinkProgram(prog);
    glDeleteShader(vs);
    glDeleteShader(fs);
    GLint ok = 0;
    glGetProgramiv(prog, GL_LINK_STATUS, &ok);
    if (!ok) {
        char log[1024];
        glGetProgramInfoLog(prog, sizeof(log), nullptr, log);
        fprintf(stderr, "GLES program link error: %s\n", log);
        glDeleteProgram(prog);
        return false;
    }
    out = {};
    out.prog = prog;
    out.uA = glGetUniformLocation(prog, "uA");
    out.uW = glGetUniformLocation(prog, "uW");
    out.uBias = glGetUniformLocation(prog, "uBias");
    out.uRes1 = glGetUniformLocation(prog, "uRes1");
    out.uRes2 = glGetUniformLocation(prog, "uRes2");
    out.uK4 = glGetUniformLocation(prog, "uK4");
    out.uScale255 = glGetUniformLocation(prog, "uScale255");
    out.uZpNorm = glGetUniformLocation(prog, "uZpNorm");
    out.uFlags = glGetUniformLocation(prog, "uFlags");
    out.uXin = glGetUniformLocation(prog, "uXin");
    out.uEmbed = glGetUniformLocation(prog, "uEmbed");
    out.uT = glGetUniformLocation(prog, "uT");
    out.uLangId = glGetUniformLocation(prog, "uLangId");
    out.uTextNormId = glGetUniformLocation(prog, "uTextNormId");
    out.uX = glGetUniformLocation(prog, "uX");
    out.uD4 = glGetUniformLocation(prog, "uD4");
    out.uInvD = glGetUniformLocation(prog, "uInvD");
    out.uEps = glGetUniformLocation(prog, "uEps");
    out.uStats = glGetUniformLocation(prog, "uStats");
    out.uGB = glGetUniformLocation(prog, "uGB");
    out.uQkv = glGetUniformLocation(prog, "uQkv");
    out.uScale = glGetUniformLocation(prog, "uScale");
    out.uScores = glGetUniformLocation(prog, "uScores");
    out.uRowStats = glGetUniformLocation(prog, "uRowStats");
    out.uSrc = glGetUniformLocation(prog, "uSrc");
    out.uLogits = glGetUniformLocation(prog, "uLogits");
    out.uPrev = glGetUniformLocation(prog, "uPrev");
    out.uColOffset = glGetUniformLocation(prog, "uColOffset");
    out.uChunkN4 = glGetUniformLocation(prog, "uChunkN4");
    out.uVocabSize = glGetUniformLocation(prog, "uVocabSize");
    out.uHasPrev = glGetUniformLocation(prog, "uHasPrev");
    return true;
}

GLuint GlesSenseVoiceRuntime::create_tex2d(int w, int h, GLenum int_fmt, GLenum fmt, GLenum type, const void* data) {
    GLuint tex = 0;
    glGenTextures(1, &tex);
    glBindTexture(GL_TEXTURE_2D, tex);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
    glPixelStorei(GL_UNPACK_ALIGNMENT, 1);
    glTexImage2D(GL_TEXTURE_2D, 0, int_fmt, w, h, 0, fmt, type, data);
    return tex;
}

GLuint GlesSenseVoiceRuntime::create_tex2d_array(int w, int h, int d, GLenum int_fmt, GLenum fmt, GLenum type) {
    GLuint tex = 0;
    glGenTextures(1, &tex);
    glBindTexture(GL_TEXTURE_2D_ARRAY, tex);
    glTexParameteri(GL_TEXTURE_2D_ARRAY, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D_ARRAY, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D_ARRAY, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D_ARRAY, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
    glTexImage3D(GL_TEXTURE_2D_ARRAY, 0, int_fmt, w, h, d, 0, fmt, type, nullptr);
    return tex;
}

bool GlesSenseVoiceRuntime::probe_fp16_mrt4() {
    GLuint test_tex = create_tex2d_array(1, 1, 4, GL_RGBA16F, GL_RGBA, GL_HALF_FLOAT);
    glBindFramebuffer(GL_FRAMEBUFFER, fbo_mrt4_);
    const GLenum bufs[4] = {GL_COLOR_ATTACHMENT0, GL_COLOR_ATTACHMENT1, GL_COLOR_ATTACHMENT2, GL_COLOR_ATTACHMENT3};
    for (int i = 0; i < 4; i++) {
        glFramebufferTextureLayer(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0 + i, test_tex, 0, i);
    }
    glDrawBuffers(4, bufs);
    GLenum st = glCheckFramebufferStatus(GL_FRAMEBUFFER);
    for (int i = 0; i < 4; i++) {
        glFramebufferTextureLayer(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0 + i, 0, 0, 0);
    }
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    glDeleteTextures(1, &test_tex);
    return st == GL_FRAMEBUFFER_COMPLETE;
}

GlesSenseVoiceRuntime::GlLN GlesSenseVoiceRuntime::upload_ln(const SenseVoiceModel& model, const LayerNormDesc& ln) {
    int32_t D4 = static_cast<int32_t>(ln.D >> 2u);
    std::vector<float> packed(size_t(D4) * 4 * 2, 0.0f);
    memcpy(packed.data(), model.params.data() + ln.gamma_off, ln.D * sizeof(float));
    memcpy(packed.data() + size_t(D4) * 4, model.params.data() + ln.beta_off, ln.D * sizeof(float));
    GLuint tex = create_tex2d(D4, 2, GL_RGBA32F, GL_RGBA, GL_FLOAT, packed.data());
    model_textures_.push_back(tex);
    return {D4, 1.0f / float(ln.D), ln.eps, tex};
}

GlesSenseVoiceRuntime::GlQL GlesSenseVoiceRuntime::upload_ql(const SenseVoiceModel& model, const QLinearDesc& ql) {
    GlQL out;
    out.K4 = static_cast<int32_t>(ql.K >> 2u);
    out.N = static_cast<int32_t>(ql.N);
    out.scale255 = ql.scale255;
    out.zp_norm = ql.zp_norm;

    int32_t N4 = static_cast<int32_t>(ql.N4);
    int32_t K = static_cast<int32_t>(ql.K);
    int32_t maxW = std::min(N4, max_tex_size_);
    const uint32_t* w_base = model.w_packed.data() + ql.w_off;
    const float* b_base = model.params.data() + ql.bias_off;

    if (N4 <= maxW) {
        GLuint w_tex = create_tex2d(N4, K, GL_RGBA8, GL_RGBA, GL_UNSIGNED_BYTE, w_base);
        std::vector<float> b_pad(size_t(N4) * 4, 0.0f);
        memcpy(b_pad.data(), b_base, ql.N * sizeof(float));
        GLuint b_tex = create_tex2d(N4, 1, GL_RGBA32F, GL_RGBA, GL_FLOAT, b_pad.data());
        model_textures_.push_back(w_tex);
        model_textures_.push_back(b_tex);
        out.chunks.push_back({0, N4, w_tex, b_tex});
    } else {
        for (int32_t off4 = 0; off4 < N4; off4 += maxW) {
            int32_t curN4 = std::min(maxW, N4 - off4);
            std::vector<uint32_t> chunkW(size_t(K) * curN4);
            for (int32_t k = 0; k < K; k++) {
                memcpy(chunkW.data() + size_t(k) * curN4, w_base + size_t(k) * N4 + off4, size_t(curN4) * 4);
            }
            int32_t col_start = off4 * 4;
            int32_t valid_cols = std::min(curN4 * 4, static_cast<int32_t>(ql.N) - col_start);
            std::vector<float> chunkB(size_t(curN4) * 4, 0.0f);
            if (valid_cols > 0) memcpy(chunkB.data(), b_base + col_start, size_t(valid_cols) * sizeof(float));
            GLuint w_tex = create_tex2d(curN4, K, GL_RGBA8, GL_RGBA, GL_UNSIGNED_BYTE, chunkW.data());
            GLuint b_tex = create_tex2d(curN4, 1, GL_RGBA32F, GL_RGBA, GL_FLOAT, chunkB.data());
            model_textures_.push_back(w_tex);
            model_textures_.push_back(b_tex);
            out.chunks.push_back({col_start, curN4, w_tex, b_tex});
        }
    }
    return out;
}

bool GlesSenseVoiceRuntime::init(const SenseVoiceModel& model, uint32_t initial_max_T, bool allow_fp16, bool low_priority) {
    low_priority_ = low_priority;
    hw_low_priority_ = false;
    ctc_lo_N_ = model.ctc_lo.N;

    dpy_ = eglGetDisplay(EGL_DEFAULT_DISPLAY);
    if (dpy_ == EGL_NO_DISPLAY) return false;
    if (eglInitialize(dpy_, nullptr, nullptr) != EGL_TRUE) return false;

    const EGLint cfg_attrs[] = {
        EGL_SURFACE_TYPE, EGL_PBUFFER_BIT,
        EGL_RENDERABLE_TYPE, EGL_OPENGL_ES3_BIT,
        EGL_RED_SIZE, 8, EGL_GREEN_SIZE, 8, EGL_BLUE_SIZE, 8, EGL_ALPHA_SIZE, 8,
        EGL_NONE
    };
    EGLConfig cfg = nullptr;
    EGLint num_cfg = 0;
    if (eglChooseConfig(dpy_, cfg_attrs, &cfg, 1, &num_cfg) != EGL_TRUE || num_cfg < 1) {
        destroy();
        return false;
    }

    const EGLint pbuf_attrs[] = { EGL_WIDTH, 1, EGL_HEIGHT, 1, EGL_NONE };
    surf_ = eglCreatePbufferSurface(dpy_, cfg, pbuf_attrs);
    if (surf_ == EGL_NO_SURFACE) { destroy(); return false; }

    constexpr EGLint kEglContextPriorityLevelImg = 0x3100;
    constexpr EGLint kEglContextPriorityLowImg = 0x3103;
    const char* egl_exts = eglQueryString(dpy_, EGL_EXTENSIONS);
    bool has_prio_ext = egl_exts && (strstr(egl_exts, "EGL_IMG_context_priority") != nullptr);
    if (low_priority_ && has_prio_ext) {
        const EGLint low_ctx_attrs[] = {
            EGL_CONTEXT_CLIENT_VERSION, 3,
            kEglContextPriorityLevelImg, kEglContextPriorityLowImg,
            EGL_NONE
        };
        ctx_ = eglCreateContext(dpy_, cfg, EGL_NO_CONTEXT, low_ctx_attrs);
        if (ctx_ != EGL_NO_CONTEXT) {
            EGLint actual_prio = 0;
            if (eglQueryContext(dpy_, ctx_, kEglContextPriorityLevelImg, &actual_prio) == EGL_TRUE) {
                hw_low_priority_ = (actual_prio == kEglContextPriorityLowImg);
            } else {
                hw_low_priority_ = true;
            }
        }
    }
    if (ctx_ == EGL_NO_CONTEXT) {
        const EGLint ctx_attrs[] = { EGL_CONTEXT_CLIENT_VERSION, 3, EGL_NONE };
        ctx_ = eglCreateContext(dpy_, cfg, EGL_NO_CONTEXT, ctx_attrs);
    }
    if (ctx_ == EGL_NO_CONTEXT) { destroy(); return false; }

    {
        EglScope scope(dpy_, surf_, ctx_);
        if (!scope.ok) { destroy(); return false; }

        const char* r = reinterpret_cast<const char*>(glGetString(GL_RENDERER));
        renderer_ = (r && *r) ? std::string(r) : "OpenGL ES";
        glGetIntegerv(GL_MAX_TEXTURE_SIZE, &max_tex_size_);
        if (max_tex_size_ < 2048) max_tex_size_ = 2048;

        glGenFramebuffers(1, &fbo_);
        glGenFramebuffers(1, &fbo_mrt4_);
        glGenVertexArrays(1, &vao_);
        glBindVertexArray(vao_);

        // Verify float FBO renderability (RGBA32F needed for LayerNorm stats & argmax)
        GLuint f32_test = create_tex2d(1, 1, GL_RGBA32F, GL_RGBA, GL_FLOAT, nullptr);
        glBindFramebuffer(GL_FRAMEBUFFER, fbo_);
        glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, f32_test, 0);
        GLenum f32_st = glCheckFramebufferStatus(GL_FRAMEBUFFER);
        glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, 0, 0);
        glDeleteTextures(1, &f32_test);
        if (f32_st != GL_FRAMEBUFFER_COMPLETE) {
            fprintf(stderr, "GLES RGBA32F FBO unsupported (status=0x%x)\n", f32_st);
            return false;
        }

        use_fp16_ = allow_fp16 && probe_fp16_mrt4();
        std::string base_label = use_fp16_ ? "OpenGL MRT4-FP16" : "OpenGL MRT4-FP32";
        tier_label_ = low_priority_
            ? (hw_low_priority_ ? (base_label + " (防卡顿·低优)") : (base_label + " (防卡顿·小块)"))
            : base_label;

        GLenum act_fmt = use_fp16_ ? GL_RGBA16F : GL_RGBA32F;
        GLenum act_type = use_fp16_ ? GL_HALF_FLOAT : GL_FLOAT;
        dummy_tex_arr_ = create_tex2d_array(1, 1, 4, act_fmt, GL_RGBA, act_type);

        if (!compile_program(FULLSCREEN_VS, EMBED_PE_MRT4_FS, p_embed_)) return false;
        if (!compile_program(FULLSCREEN_VS, LN_STATS_FS, p_ln_stats_)) return false;
        if (!compile_program(FULLSCREEN_VS, LN_APPLY_MRT4_FS, p_ln_apply_)) return false;
        if (!compile_program(FULLSCREEN_VS, use_fp16_ ? QLINEAR_MRT4_FP16_FS : QLINEAR_MRT4_FP32_FS, p_qlinear_)) return false;
        if (!compile_program(FULLSCREEN_VS, MHA_QK_FS, p_mha_qk_)) return false;
        if (!compile_program(FULLSCREEN_VS, SOFTMAX_STATS_FS, p_sm_stats_)) return false;
        if (!compile_program(FULLSCREEN_VS, MHA_PV_MRT4_FS, p_mha_pv_)) return false;
        if (!compile_program(FULLSCREEN_VS, FSMN_MRT4_FS, p_fsmn_)) return false;
        if (!compile_program(FULLSCREEN_VS, COPY_MRT4_FS, p_copy_)) return false;
        if (!compile_program(FULLSCREEN_VS, CTC_ARGMAX_FS, p_argmax_)) return false;

        embed_tex_ = create_tex2d(140, 16, GL_RGBA32F, GL_RGBA, GL_FLOAT, model.params.data() + model.embed_off);
        model_textures_.push_back(embed_tex_);

        auto upload_layer = [&](const SanmLayerDesc& L) -> GlSanmLayer {
            GlSanmLayer g;
            g.norm1 = upload_ln(model, L.norm1);
            g.qkv = upload_ql(model, L.qkv);
            g.fsmn_tex = create_tex2d(128, 11, GL_RGBA32F, GL_RGBA, GL_FLOAT, model.params.data() + L.fsmn_w_off);
            model_textures_.push_back(g.fsmn_tex);
            g.out = upload_ql(model, L.out);
            g.has_attn_residual = L.has_attn_residual;
            g.norm2 = upload_ln(model, L.norm2);
            g.ff1 = upload_ql(model, L.ff1);
            g.ff2 = upload_ql(model, L.ff2);
            return g;
        };

        encoders_.reserve(model.encoders.size());
        for (const auto& L : model.encoders) encoders_.push_back(upload_layer(L));
        after_norm_ = upload_ln(model, model.after_norm);
        tp_encoders_.reserve(model.tp_encoders.size());
        for (const auto& L : model.tp_encoders) tp_encoders_.push_back(upload_layer(L));
        tp_norm_ = upload_ln(model, model.tp_norm);
        ctc_lo_ = upload_ql(model, model.ctc_lo);

        if (!ensure_activation_capacity(std::max<uint32_t>(initial_max_T, 256u))) return false;
        glFinish();
    }
    return true;
}

bool GlesSenseVoiceRuntime::ensure_activation_capacity(uint32_t need_T) {
    if (max_T_ >= need_T && t_x_ != 0) return true;
    auto del = [](GLuint& t) { if (t) { glDeleteTextures(1, &t); t = 0; } };
    del(t_xin_); del(t_x_); del(t_x2_); del(t_h_);
    del(t_ln_stats_); del(t_qkv_); del(t_scores_); del(t_row_stats_);
    del(t_ctx_); del(t_fsmn_); del(t_ff1_); del(t_logits_);
    del(t_argmax_a_); del(t_argmax_b_);

    uint32_t cap = std::max<uint32_t>(need_T, 256u);
    uint32_t cap4 = (cap + 3u) / 4u;
    int max_logit_w = ctc_lo_.chunks[0].n4;
    GLenum act_fmt = use_fp16_ ? GL_RGBA16F : GL_RGBA32F;
    GLenum act_type = use_fp16_ ? GL_HALF_FLOAT : GL_FLOAT;

    t_xin_ = create_tex2d(140, cap, GL_RGBA32F, GL_RGBA, GL_FLOAT, nullptr);
    t_x_ = create_tex2d_array(140, cap4, 4, act_fmt, GL_RGBA, act_type);
    t_x2_ = create_tex2d_array(128, cap4, 4, act_fmt, GL_RGBA, act_type);
    t_h_ = create_tex2d_array(140, cap4, 4, act_fmt, GL_RGBA, act_type);
    t_ln_stats_ = create_tex2d(1, cap, GL_RGBA32F, GL_RGBA, GL_FLOAT, nullptr);
    t_qkv_ = create_tex2d_array(384, cap4, 4, act_fmt, GL_RGBA, act_type);
    t_scores_ = create_tex2d(cap, 4 * cap, GL_R32F, GL_RED, GL_FLOAT, nullptr);
    t_row_stats_ = create_tex2d(1, 4 * cap, GL_RGBA32F, GL_RGBA, GL_FLOAT, nullptr);
    t_ctx_ = create_tex2d_array(128, cap4, 4, act_fmt, GL_RGBA, act_type);
    t_fsmn_ = create_tex2d_array(128, cap4, 4, act_fmt, GL_RGBA, act_type);
    t_ff1_ = create_tex2d_array(512, cap4, 4, act_fmt, GL_RGBA, act_type);
    t_logits_ = create_tex2d_array(max_logit_w, cap4, 4, act_fmt, GL_RGBA, act_type);
    t_argmax_a_ = create_tex2d(1, cap, GL_RGBA32F, GL_RGBA, GL_FLOAT, nullptr);
    t_argmax_b_ = create_tex2d(1, cap, GL_RGBA32F, GL_RGBA, GL_FLOAT, nullptr);
    max_T_ = cap;
    return true;
}

void GlesSenseVoiceRuntime::bind_tex2d(int unit, GLuint tex) {
    glActiveTexture(GL_TEXTURE0 + unit);
    glBindTexture(GL_TEXTURE_2D, tex);
    bound_slots_.push_back({unit, GL_TEXTURE_2D});
}

void GlesSenseVoiceRuntime::bind_tex_arr(int unit, GLuint tex) {
    glActiveTexture(GL_TEXTURE0 + unit);
    glBindTexture(GL_TEXTURE_2D_ARRAY, tex);
    bound_slots_.push_back({unit, GL_TEXTURE_2D_ARRAY});
}

void GlesSenseVoiceRuntime::unbind_all() {
    for (const auto& s : bound_slots_) {
        glActiveTexture(GL_TEXTURE0 + s.unit);
        glBindTexture(s.target, 0);
    }
    bound_slots_.clear();
}

void GlesSenseVoiceRuntime::draw_to_2d(GLuint out_tex, int w, int h) {
    glBindFramebuffer(GL_FRAMEBUFFER, fbo_);
    glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, out_tex, 0);
    const GLenum buf0 = GL_COLOR_ATTACHMENT0;
    glDrawBuffers(1, &buf0);
    glViewport(0, 0, w, h);
    glDrawArrays(GL_TRIANGLES, 0, 3);
    unbind_all();
}

void GlesSenseVoiceRuntime::draw_to_mrt4(GLuint out_tex_arr, int w, int h) {
    glBindFramebuffer(GL_FRAMEBUFFER, fbo_mrt4_);
    glFramebufferTextureLayer(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, out_tex_arr, 0, 0);
    glFramebufferTextureLayer(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT1, out_tex_arr, 0, 1);
    glFramebufferTextureLayer(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT2, out_tex_arr, 0, 2);
    glFramebufferTextureLayer(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT3, out_tex_arr, 0, 3);
    const GLenum bufs[4] = {GL_COLOR_ATTACHMENT0, GL_COLOR_ATTACHMENT1, GL_COLOR_ATTACHMENT2, GL_COLOR_ATTACHMENT3};
    glDrawBuffers(4, bufs);
    glViewport(0, 0, w, h);
    glDrawArrays(GL_TRIANGLES, 0, 3);
    unbind_all();
}

void GlesSenseVoiceRuntime::run_layernorm(GLuint in_tex_arr, GLuint out_tex_arr, int T, int T4, const GlLN& ln) {
    glUseProgram(p_ln_stats_.prog);
    bind_tex_arr(0, in_tex_arr);
    glUniform1i(p_ln_stats_.uX, 0);
    glUniform1i(p_ln_stats_.uD4, ln.D4);
    glUniform1f(p_ln_stats_.uInvD, ln.invD);
    glUniform1f(p_ln_stats_.uEps, ln.eps);
    draw_to_2d(t_ln_stats_, 1, T);

    glUseProgram(p_ln_apply_.prog);
    bind_tex_arr(0, in_tex_arr);
    bind_tex2d(1, t_ln_stats_);
    bind_tex2d(2, ln.gb_tex);
    glUniform1i(p_ln_apply_.uX, 0);
    glUniform1i(p_ln_apply_.uStats, 1);
    glUniform1i(p_ln_apply_.uGB, 2);
    glUniform1i(p_ln_apply_.uT, T);
    draw_to_mrt4(out_tex_arr, ln.D4, T4);
}

void GlesSenseVoiceRuntime::run_qlinear_chunk(GLuint in_tex_arr, GLuint out_tex_arr, int T4, const GlQL& ql,
                                              const GlQLChunk& ch, int flags, GLuint res1_arr, GLuint res2_arr) {
    glUseProgram(p_qlinear_.prog);
    bind_tex_arr(0, in_tex_arr);
    bind_tex2d(1, ch.w_tex);
    bind_tex2d(2, ch.b_tex);
    bind_tex_arr(3, res1_arr ? res1_arr : dummy_tex_arr_);
    bind_tex_arr(4, res2_arr ? res2_arr : dummy_tex_arr_);
    glUniform1i(p_qlinear_.uA, 0);
    glUniform1i(p_qlinear_.uW, 1);
    glUniform1i(p_qlinear_.uBias, 2);
    glUniform1i(p_qlinear_.uRes1, 3);
    glUniform1i(p_qlinear_.uRes2, 4);
    glUniform1i(p_qlinear_.uK4, ql.K4);
    glUniform1f(p_qlinear_.uScale255, ql.scale255);
    glUniform1f(p_qlinear_.uZpNorm, ql.zp_norm);
    glUniform1i(p_qlinear_.uFlags, flags);
    draw_to_mrt4(out_tex_arr, ch.n4, T4);
}

void GlesSenseVoiceRuntime::run_sanm_layer(const GlSanmLayer& L, int T, int T4, GLuint x_arr) {
    run_layernorm(x_arr, t_h_, T, T4, L.norm1);
    run_qlinear_chunk(t_h_, t_qkv_, T4, L.qkv, L.qkv.chunks[0], 0);

    glUseProgram(p_mha_qk_.prog);
    bind_tex_arr(0, t_qkv_);
    glUniform1i(p_mha_qk_.uQkv, 0);
    glUniform1i(p_mha_qk_.uT, T);
    glUniform1f(p_mha_qk_.uScale, 0.0883883461356163f);
    draw_to_2d(t_scores_, T, 4 * T);

    glUseProgram(p_sm_stats_.prog);
    bind_tex2d(0, t_scores_);
    glUniform1i(p_sm_stats_.uScores, 0);
    glUniform1i(p_sm_stats_.uT, T);
    draw_to_2d(t_row_stats_, 1, 4 * T);

    glUseProgram(p_mha_pv_.prog);
    bind_tex2d(0, t_scores_);
    bind_tex2d(1, t_row_stats_);
    bind_tex_arr(2, t_qkv_);
    glUniform1i(p_mha_pv_.uScores, 0);
    glUniform1i(p_mha_pv_.uRowStats, 1);
    glUniform1i(p_mha_pv_.uQkv, 2);
    glUniform1i(p_mha_pv_.uT, T);
    draw_to_mrt4(t_ctx_, 128, T4);

    glUseProgram(p_fsmn_.prog);
    bind_tex_arr(0, t_qkv_);
    bind_tex2d(1, L.fsmn_tex);
    glUniform1i(p_fsmn_.uQkv, 0);
    glUniform1i(p_fsmn_.uW, 1);
    glUniform1i(p_fsmn_.uT, T);
    draw_to_mrt4(t_fsmn_, 128, T4);

    int out_flags = L.has_attn_residual ? 6 : 2;
    run_qlinear_chunk(t_ctx_, t_x2_, T4, L.out, L.out.chunks[0], out_flags, t_fsmn_, x_arr);
    run_layernorm(t_x2_, t_h_, T, T4, L.norm2);
    run_qlinear_chunk(t_h_, t_ff1_, T4, L.ff1, L.ff1.chunks[0], 1);
    run_qlinear_chunk(t_ff1_, x_arr, T4, L.ff2, L.ff2.chunks[0], 2, t_x2_);
}

bool GlesSenseVoiceRuntime::run_argmax(const float* x_in, uint32_t T_raw, uint32_t lang_id, uint32_t text_norm_id,
                                       std::vector<int32_t>& ids_out) {
    EglScope scope(dpy_, surf_, ctx_);
    if (!scope.ok) return false;

    int T = static_cast<int>(T_raw + 4);
    int T4 = (T + 3) / 4;
    if (!ensure_activation_capacity(static_cast<uint32_t>(T))) return false;
    glBindVertexArray(vao_);

    glBindTexture(GL_TEXTURE_2D, t_xin_);
    glPixelStorei(GL_UNPACK_ALIGNMENT, 1);
    glTexSubImage2D(GL_TEXTURE_2D, 0, 0, 0, 140, static_cast<GLsizei>(T_raw), GL_RGBA, GL_FLOAT, x_in);

    glUseProgram(p_embed_.prog);
    bind_tex2d(0, t_xin_);
    bind_tex2d(1, embed_tex_);
    glUniform1i(p_embed_.uXin, 0);
    glUniform1i(p_embed_.uEmbed, 1);
    glUniform1i(p_embed_.uT, T);
    glUniform1i(p_embed_.uLangId, static_cast<int>(lang_id));
    glUniform1i(p_embed_.uTextNormId, static_cast<int>(text_norm_id));
    draw_to_mrt4(t_x_, 140, T4);

    // In low_priority_ mode (with EGL_CONTEXT_PRIORITY_LOW_IMG), flush every 5 layers (~14 flushes)
    // without blocking on glClientWaitSync so KGSL preempts cleanly for foreground 60/120fps frames
    // via hardware LOW context priority without draining the pipeline or dropping GPU clocks.
    const int flush_stride = low_priority_ ? 5 : 14;
    int global_layer = 0;
    for (const auto& L : encoders_) {
        run_sanm_layer(L, T, T4, t_x_);
        if (++global_layer % flush_stride == 0) glFlush();
    }

    run_layernorm(t_x_, t_x2_, T, T4, after_norm_);
    glUseProgram(p_copy_.prog);
    bind_tex_arr(0, t_x2_);
    glUniform1i(p_copy_.uSrc, 0);
    draw_to_mrt4(t_x_, 128, T4);

    for (const auto& L : tp_encoders_) {
        run_sanm_layer(L, T, T4, t_x_);
        if (++global_layer % flush_stride == 0) glFlush();
    }

    run_layernorm(t_x_, t_h_, T, T4, tp_norm_);

    GLuint cur_arg_out = t_argmax_a_;
    GLuint prev_arg = t_argmax_b_;
    for (size_t ci = 0; ci < ctc_lo_.chunks.size(); ci++) {
        const auto& ch = ctc_lo_.chunks[ci];
        run_qlinear_chunk(t_h_, t_logits_, T4, ctc_lo_, ch, 0);
        glUseProgram(p_argmax_.prog);
        bind_tex_arr(0, t_logits_);
        bind_tex2d(1, prev_arg);
        glUniform1i(p_argmax_.uLogits, 0);
        glUniform1i(p_argmax_.uPrev, 1);
        glUniform1i(p_argmax_.uColOffset, ch.col_offset);
        glUniform1i(p_argmax_.uChunkN4, ch.n4);
        glUniform1i(p_argmax_.uVocabSize, ctc_lo_.N);
        glUniform1i(p_argmax_.uHasPrev, ci > 0 ? 1 : 0);
        draw_to_2d(cur_arg_out, 1, T);
        std::swap(prev_arg, cur_arg_out);
        if (low_priority_ && ci + 1 < ctc_lo_.chunks.size()) {
            glFlush();
        }
    }

    std::vector<float> arg_data(size_t(T) * 4, 0.0f);
    glBindFramebuffer(GL_FRAMEBUFFER, fbo_);
    glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, prev_arg, 0);
    glPixelStorei(GL_PACK_ALIGNMENT, 1);
    glReadPixels(0, 0, 1, T, GL_RGBA, GL_FLOAT, arg_data.data());

    ids_out.resize(static_cast<size_t>(T));
    for (int t = 0; t < T; t++) {
        int32_t lo = static_cast<int32_t>(std::lround(arg_data[size_t(t) * 4 + 0]));
        int32_t hi = static_cast<int32_t>(std::lround(arg_data[size_t(t) * 4 + 1]));
        ids_out[size_t(t)] = lo + (hi << 8);
    }
    return true;
}

void GlesSenseVoiceRuntime::destroy() {
    if (dpy_ != EGL_NO_DISPLAY && ctx_ != EGL_NO_CONTEXT) {
        {
            EglScope scope(dpy_, surf_, ctx_);
            if (scope.ok) {
                if (!model_textures_.empty()) {
                    glDeleteTextures(static_cast<GLsizei>(model_textures_.size()), model_textures_.data());
                    model_textures_.clear();
                }
                auto del = [](GLuint& t) { if (t) { glDeleteTextures(1, &t); t = 0; } };
                del(dummy_tex_arr_);
                del(t_xin_); del(t_x_); del(t_x2_); del(t_h_);
                del(t_ln_stats_); del(t_qkv_); del(t_scores_); del(t_row_stats_);
                del(t_ctx_); del(t_fsmn_); del(t_ff1_); del(t_logits_);
                del(t_argmax_a_); del(t_argmax_b_);

                auto dprog = [](GlProg& p) { if (p.prog) { glDeleteProgram(p.prog); p.prog = 0; } };
                dprog(p_embed_); dprog(p_ln_stats_); dprog(p_ln_apply_); dprog(p_qlinear_);
                dprog(p_mha_qk_); dprog(p_sm_stats_); dprog(p_mha_pv_); dprog(p_fsmn_);
                dprog(p_copy_); dprog(p_argmax_);

                if (fbo_) { glDeleteFramebuffers(1, &fbo_); fbo_ = 0; }
                if (fbo_mrt4_) { glDeleteFramebuffers(1, &fbo_mrt4_); fbo_mrt4_ = 0; }
                if (vao_) { glDeleteVertexArrays(1, &vao_); vao_ = 0; }
            }
        }
        eglDestroyContext(dpy_, ctx_);
        ctx_ = EGL_NO_CONTEXT;
    }
    if (dpy_ != EGL_NO_DISPLAY && surf_ != EGL_NO_SURFACE) {
        eglDestroySurface(dpy_, surf_);
        surf_ = EGL_NO_SURFACE;
    }
    if (dpy_ != EGL_NO_DISPLAY) {
        // EGL_DEFAULT_DISPLAY由同进程的ASR、声纹和WebView共享，不能在单个引擎析构时终止。
        dpy_ = EGL_NO_DISPLAY;
    }
    encoders_.clear();
    tp_encoders_.clear();
    max_T_ = 0;
}

#else

GlesSenseVoiceRuntime::~GlesSenseVoiceRuntime() { destroy(); }
bool GlesSenseVoiceRuntime::init(const SenseVoiceModel&, uint32_t, bool, bool) { return false; }
bool GlesSenseVoiceRuntime::run_argmax(const float*, uint32_t, uint32_t, uint32_t, std::vector<int32_t>&) { return false; }
void GlesSenseVoiceRuntime::destroy() {}

#endif
