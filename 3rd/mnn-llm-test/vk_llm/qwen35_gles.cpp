#include "qwen35_gles.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstring>

#if defined(__ANDROID__) || defined(ENABLE_GLES)

namespace {

static uint16_t f32_to_f16(float f) {
    uint32_t x;
    memcpy(&x, &f, 4);
    uint32_t s = (x >> 16) & 0x8000u;
    int32_t e = int32_t((x >> 23) & 0xFFu) - 127 + 15;
    uint32_t m = x & 0x7FFFFFu;
    if (e <= 0) {
        if (e < -10) return static_cast<uint16_t>(s);
        m |= 0x800000u;
        return static_cast<uint16_t>(s | ((m >> (14 - e)) + ((m >> (13 - e)) & 1u)));
    }
    if (e >= 31) return static_cast<uint16_t>(s | 0x7C00u);
    uint32_t r = s | (uint32_t(e) << 10) | (m >> 13);
    if ((m & 0x1FFFu) > 0x1000u || ((m & 0x1FFFu) == 0x1000u && (r & 1u))) r++;
    return static_cast<uint16_t>(r);
}

struct EglGuard {
    EGLDisplay dpy;
    EGLDisplay prev_dpy;
    EGLSurface prev_draw, prev_read;
    EGLContext prev_ctx;
    bool ok = false;
    EglGuard(EGLDisplay d, EGLSurface s, EGLContext c) : dpy(d) {
        prev_dpy = eglGetCurrentDisplay();
        prev_draw = eglGetCurrentSurface(EGL_DRAW);
        prev_read = eglGetCurrentSurface(EGL_READ);
        prev_ctx = eglGetCurrentContext();
        ok = (eglMakeCurrent(dpy, s, s, c) == EGL_TRUE);
    }
    ~EglGuard() {
        if (ok) {
            if (prev_dpy != EGL_NO_DISPLAY && prev_ctx != EGL_NO_CONTEXT) {
                eglMakeCurrent(prev_dpy, prev_draw, prev_read, prev_ctx);
            } else {
                eglMakeCurrent(dpy, EGL_NO_SURFACE, EGL_NO_SURFACE, EGL_NO_CONTEXT);
            }
        }
    }
};

static const GLenum kDrawBufs4[4] = {
    GL_COLOR_ATTACHMENT0, GL_COLOR_ATTACHMENT1, GL_COLOR_ATTACHMENT2, GL_COLOR_ATTACHMENT3
};

static const char* VS_FULLSCREEN = R"(#version 300 es
void main() {
    vec2 p = vec2((gl_VertexID == 1) ? 3.0 : -1.0, (gl_VertexID == 2) ? 3.0 : -1.0);
    gl_Position = vec4(p, 0.0, 1.0);
}
)";

// 1) Q4 Group-64 Linear MRT4 (16 output channels per fragment = 4 RGBA16F layers!)
//    uW:  GL_RGBA8UI [ (K/8)*tiles, M/tiles ]  (1 texel = 4 bytes = 8 INT4 nibbles)
//    uZS: GL_RG16F   [ (K/64)*tiles, M/tiles ] (r = zero_adj, g = scale)
//    Normal layers: uLmTiles=0 -> frag.x = token t, frag.y = out_g (0..M/16-1)
//    lm_head:       uLmTiles=1 -> frag.x = tile (0..31), frag.y = row_g (0..484), t_in = uInTOff
static const char* FS_Q4_LINEAR = R"(#version 300 es
precision mediump float;
precision highp int;
precision mediump sampler2D;
precision mediump sampler2DArray;
precision highp usampler2D;

uniform sampler2DArray uIn;
uniform sampler2DArray uRes;
uniform usampler2D uW;
uniform sampler2D uZS;
uniform int uK;
uniform int uAddRes;
uniform int uLmTiles;
uniform int uInTOff;
uniform int uSplitK; // 1 for normal/prefill/lm_head, 8 for L=1 decode Split-K!

layout(location = 0) out vec4 out0;
layout(location = 1) out vec4 out1;
layout(location = 2) out vec4 out2;
layout(location = 3) out vec4 out3;

float dot_u4(uvec4 w, vec4 xe, vec4 xo) {
    return dot(vec4(w >> 4u), xe) + dot(vec4(w & 15u), xo);
}

void main() {
    int fx = int(gl_FragCoord.x);
    int gy = int(gl_FragCoord.y);
    int tile = (uLmTiles != 0) ? fx : 0;
    int t_in = (uLmTiles != 0 || uSplitK > 1) ? uInTOff : (fx + uInTOff);
    int row0 = gy * 16;

    int G    = uK >> 6;
    int g_per = G / uSplitK;
    int g_beg = (uSplitK > 1) ? (fx * g_per) : 0;
    int g_end = (uSplitK > 1) ? (g_beg + g_per) : G;

    int wx0  = tile * (uK >> 3);
    int zsx0 = tile * G;

    highp vec4 acc0 = vec4(0.0);
    highp vec4 acc1 = vec4(0.0);
    highp vec4 acc2 = vec4(0.0);
    highp vec4 acc3 = vec4(0.0);

    for (int g = g_beg; g < g_end; g++) {
        vec4 q0 = vec4(0.0);
        vec4 q1 = vec4(0.0);
        vec4 q2 = vec4(0.0);
        vec4 q3 = vec4(0.0);
        float sx = 0.0;
        int xg0 = g * 4;
        int wx_g = wx0 + g * 8;

        for (int k = 0; k < 8; k++) {
            int xg = xg0 + (k >> 1);
            int xl = (k & 1) * 2;
            vec4 a = texelFetch(uIn, ivec3(t_in, xg, xl), 0);
            vec4 b = texelFetch(uIn, ivec3(t_in, xg, xl + 1), 0);
            vec4 xe = vec4(a.x, a.z, b.x, b.z);
            vec4 xo = vec4(a.y, a.w, b.y, b.w);
            sx += (a.x + a.y + a.z + a.w) + (b.x + b.y + b.z + b.w);
            int wx = wx_g + k;

            q0.x += dot_u4(texelFetch(uW, ivec2(wx, row0 +  0), 0), xe, xo);
            q0.y += dot_u4(texelFetch(uW, ivec2(wx, row0 +  1), 0), xe, xo);
            q0.z += dot_u4(texelFetch(uW, ivec2(wx, row0 +  2), 0), xe, xo);
            q0.w += dot_u4(texelFetch(uW, ivec2(wx, row0 +  3), 0), xe, xo);
            q1.x += dot_u4(texelFetch(uW, ivec2(wx, row0 +  4), 0), xe, xo);
            q1.y += dot_u4(texelFetch(uW, ivec2(wx, row0 +  5), 0), xe, xo);
            q1.z += dot_u4(texelFetch(uW, ivec2(wx, row0 +  6), 0), xe, xo);
            q1.w += dot_u4(texelFetch(uW, ivec2(wx, row0 +  7), 0), xe, xo);
            q2.x += dot_u4(texelFetch(uW, ivec2(wx, row0 +  8), 0), xe, xo);
            q2.y += dot_u4(texelFetch(uW, ivec2(wx, row0 +  9), 0), xe, xo);
            q2.z += dot_u4(texelFetch(uW, ivec2(wx, row0 + 10), 0), xe, xo);
            q2.w += dot_u4(texelFetch(uW, ivec2(wx, row0 + 11), 0), xe, xo);
            q3.x += dot_u4(texelFetch(uW, ivec2(wx, row0 + 12), 0), xe, xo);
            q3.y += dot_u4(texelFetch(uW, ivec2(wx, row0 + 13), 0), xe, xo);
            q3.z += dot_u4(texelFetch(uW, ivec2(wx, row0 + 14), 0), xe, xo);
            q3.w += dot_u4(texelFetch(uW, ivec2(wx, row0 + 15), 0), xe, xo);
        }

        int zx = zsx0 + g;
        vec2 zs;
        zs = texelFetch(uZS, ivec2(zx, row0 +  0), 0).rg; acc0.x += q0.x * zs.y + sx * zs.x;
        zs = texelFetch(uZS, ivec2(zx, row0 +  1), 0).rg; acc0.y += q0.y * zs.y + sx * zs.x;
        zs = texelFetch(uZS, ivec2(zx, row0 +  2), 0).rg; acc0.z += q0.z * zs.y + sx * zs.x;
        zs = texelFetch(uZS, ivec2(zx, row0 +  3), 0).rg; acc0.w += q0.w * zs.y + sx * zs.x;
        zs = texelFetch(uZS, ivec2(zx, row0 +  4), 0).rg; acc1.x += q1.x * zs.y + sx * zs.x;
        zs = texelFetch(uZS, ivec2(zx, row0 +  5), 0).rg; acc1.y += q1.y * zs.y + sx * zs.x;
        zs = texelFetch(uZS, ivec2(zx, row0 +  6), 0).rg; acc1.z += q1.z * zs.y + sx * zs.x;
        zs = texelFetch(uZS, ivec2(zx, row0 +  7), 0).rg; acc1.w += q1.w * zs.y + sx * zs.x;
        zs = texelFetch(uZS, ivec2(zx, row0 +  8), 0).rg; acc2.x += q2.x * zs.y + sx * zs.x;
        zs = texelFetch(uZS, ivec2(zx, row0 +  9), 0).rg; acc2.y += q2.y * zs.y + sx * zs.x;
        zs = texelFetch(uZS, ivec2(zx, row0 + 10), 0).rg; acc2.z += q2.z * zs.y + sx * zs.x;
        zs = texelFetch(uZS, ivec2(zx, row0 + 11), 0).rg; acc2.w += q2.w * zs.y + sx * zs.x;
        zs = texelFetch(uZS, ivec2(zx, row0 + 12), 0).rg; acc3.x += q3.x * zs.y + sx * zs.x;
        zs = texelFetch(uZS, ivec2(zx, row0 + 13), 0).rg; acc3.y += q3.y * zs.y + sx * zs.x;
        zs = texelFetch(uZS, ivec2(zx, row0 + 14), 0).rg; acc3.z += q3.z * zs.y + sx * zs.x;
        zs = texelFetch(uZS, ivec2(zx, row0 + 15), 0).rg; acc3.w += q3.w * zs.y + sx * zs.x;
    }

    if (uAddRes != 0 && uSplitK == 1) {
        acc0 += texelFetch(uRes, ivec3(fx, gy, 0), 0);
        acc1 += texelFetch(uRes, ivec3(fx, gy, 1), 0);
        acc2 += texelFetch(uRes, ivec3(fx, gy, 2), 0);
        acc3 += texelFetch(uRes, ivec3(fx, gy, 3), 0);
    }
    out0 = acc0; out1 = acc1; out2 = acc2; out3 = acc3;
}
)";

// 1b) Split-K Reduction MRT4: sums uS partial columns [0..uS-1] + optional residual
static const char* FS_REDUCE_K = R"(#version 300 es
precision highp float;
precision highp int;
precision mediump sampler2DArray;

uniform sampler2DArray uIn;
uniform sampler2DArray uRes;
uniform int uS;
uniform int uAddRes;

layout(location = 0) out vec4 out0;
layout(location = 1) out vec4 out1;
layout(location = 2) out vec4 out2;
layout(location = 3) out vec4 out3;

void main() {
    int gy = int(gl_FragCoord.y);
    vec4 s0 = vec4(0.0), s1 = vec4(0.0), s2 = vec4(0.0), s3 = vec4(0.0);
    for (int i = 0; i < uS; i++) {
        s0 += texelFetch(uIn, ivec3(i, gy, 0), 0);
        s1 += texelFetch(uIn, ivec3(i, gy, 1), 0);
        s2 += texelFetch(uIn, ivec3(i, gy, 2), 0);
        s3 += texelFetch(uIn, ivec3(i, gy, 3), 0);
    }
    if (uAddRes != 0) {
        s0 += texelFetch(uRes, ivec3(0, gy, 0), 0);
        s1 += texelFetch(uRes, ivec3(0, gy, 1), 0);
        s2 += texelFetch(uRes, ivec3(0, gy, 2), 0);
        s3 += texelFetch(uRes, ivec3(0, gy, 3), 0);
    }
    out0 = s0; out1 = s1; out2 = s2; out3 = s3;
}
)";

// 2) RMSNorm(1024) MRT4: [L, 64, 4]
static const char* FS_RMSNORM = R"(#version 300 es
precision highp float;
precision highp int;
precision mediump sampler2DArray;
precision highp sampler2D;

uniform sampler2DArray uIn;
uniform sampler2D uW;
uniform int uRow;
uniform int uTOff;

layout(location = 0) out vec4 out0;
layout(location = 1) out vec4 out1;
layout(location = 2) out vec4 out2;
layout(location = 3) out vec4 out3;

void main() {
    int t  = int(gl_FragCoord.x) + uTOff;
    int gy = int(gl_FragCoord.y);
    float ss = 0.0;
    for (int g = 0; g < 64; g++) {
        vec4 v0 = texelFetch(uIn, ivec3(t, g, 0), 0);
        vec4 v1 = texelFetch(uIn, ivec3(t, g, 1), 0);
        vec4 v2 = texelFetch(uIn, ivec3(t, g, 2), 0);
        vec4 v3 = texelFetch(uIn, ivec3(t, g, 3), 0);
        ss += dot(v0, v0) + dot(v1, v1) + dot(v2, v2) + dot(v3, v3);
    }
    float inv = inversesqrt(ss * (1.0 / 1024.0) + 1e-6);
    int c4 = gy * 4;
    out0 = texelFetch(uIn, ivec3(t, gy, 0), 0) * inv * texelFetch(uW, ivec2(c4 + 0, uRow), 0);
    out1 = texelFetch(uIn, ivec3(t, gy, 1), 0) * inv * texelFetch(uW, ivec2(c4 + 1, uRow), 0);
    out2 = texelFetch(uIn, ivec3(t, gy, 2), 0) * inv * texelFetch(uW, ivec2(c4 + 2, uRow), 0);
    out3 = texelFetch(uIn, ivec3(t, gy, 3), 0) * inv * texelFetch(uW, ivec2(c4 + 3, uRow), 0);
}
)";

// 3a) DeltaNet Causal Conv1D (k=4) + SiLU MRT4: [L, 384, 4]
static const char* FS_CONV1D = R"(#version 300 es
precision highp float;
precision highp int;
precision mediump sampler2DArray;

uniform sampler2DArray uQkv;
uniform sampler2DArray uState; // [3, 384, 4]
uniform sampler2DArray uW;     // [4, 18*384, 4]
uniform int uLaIdx;

layout(location = 0) out vec4 out0;
layout(location = 1) out vec4 out1;
layout(location = 2) out vec4 out2;
layout(location = 3) out vec4 out3;

vec4 fetch_tap(int t_pos, int gy, int l) {
    if (t_pos < 0) return texelFetch(uState, ivec3(3 + t_pos, gy, l), 0);
    return texelFetch(uQkv, ivec3(t_pos, gy, l), 0);
}
vec4 silu(vec4 v) { return v / (vec4(1.0) + exp(clamp(-v, vec4(-20.0), vec4(20.0)))); }

void main() {
    int t  = int(gl_FragCoord.x);
    int gy = int(gl_FragCoord.y);
    int wy = uLaIdx * 384 + gy;
    vec4 s0 = vec4(0.0), s1 = vec4(0.0), s2 = vec4(0.0), s3 = vec4(0.0);
    for (int k = 0; k < 4; k++) {
        int tp = t - (3 - k);
        s0 += fetch_tap(tp, gy, 0) * texelFetch(uW, ivec3(k, wy, 0), 0);
        s1 += fetch_tap(tp, gy, 1) * texelFetch(uW, ivec3(k, wy, 1), 0);
        s2 += fetch_tap(tp, gy, 2) * texelFetch(uW, ivec3(k, wy, 2), 0);
        s3 += fetch_tap(tp, gy, 3) * texelFetch(uW, ivec3(k, wy, 3), 0);
    }
    out0 = silu(s0); out1 = silu(s1); out2 = silu(s2); out3 = silu(s3);
}
)";

// 3b) Update ConvState [3, 384, 4] from old state + last L tokens of uQkv
static const char* FS_CONV_UPD = R"(#version 300 es
precision highp float;
precision highp int;
precision mediump sampler2DArray;

uniform sampler2DArray uQkv;
uniform sampler2DArray uState;
uniform int uL;

layout(location = 0) out vec4 out0;
layout(location = 1) out vec4 out1;
layout(location = 2) out vec4 out2;
layout(location = 3) out vec4 out3;

void main() {
    int s  = int(gl_FragCoord.x); // 0, 1, 2 -> corresponds to token index uL - 3 + s
    int gy = int(gl_FragCoord.y);
    int tp = uL - 3 + s;
    if (tp < 0) {
        out0 = texelFetch(uState, ivec3(3 + tp, gy, 0), 0);
        out1 = texelFetch(uState, ivec3(3 + tp, gy, 1), 0);
        out2 = texelFetch(uState, ivec3(3 + tp, gy, 2), 0);
        out3 = texelFetch(uState, ivec3(3 + tp, gy, 3), 0);
    } else {
        out0 = texelFetch(uQkv, ivec3(tp, gy, 0), 0);
        out1 = texelFetch(uQkv, ivec3(tp, gy, 1), 0);
        out2 = texelFetch(uQkv, ivec3(tp, gy, 2), 0);
        out3 = texelFetch(uQkv, ivec3(tp, gy, 3), 0);
    }
}
)";

// 4a) DeltaNet L2-norm Q (x=0, scaled by 1/sqrt(128)) and K (x=1): [2, 128, 4]
static const char* FS_DN_QK = R"(#version 300 es
precision highp float;
precision highp int;
precision mediump sampler2DArray;

uniform sampler2DArray uConv; // [L, 384, 4]: 0..127=Q, 128..255=K, 256..383=V
uniform int uT;

layout(location = 0) out vec4 out0;
layout(location = 1) out vec4 out1;
layout(location = 2) out vec4 out2;
layout(location = 3) out vec4 out3;

void main() {
    int is_k = int(gl_FragCoord.x); // 0=Q, 1=K
    int gy   = int(gl_FragCoord.y); // h*8 + dg (0..127)
    int h    = gy >> 3;
    int base = is_k * 128 + h * 8;
    float ss = 0.0;
    for (int dg = 0; dg < 8; dg++) {
        vec4 v0 = texelFetch(uConv, ivec3(uT, base + dg, 0), 0);
        vec4 v1 = texelFetch(uConv, ivec3(uT, base + dg, 1), 0);
        vec4 v2 = texelFetch(uConv, ivec3(uT, base + dg, 2), 0);
        vec4 v3 = texelFetch(uConv, ivec3(uT, base + dg, 3), 0);
        ss += dot(v0, v0) + dot(v1, v1) + dot(v2, v2) + dot(v3, v3);
    }
    float sc = inversesqrt(ss + 1e-6) * ((is_k == 0) ? 0.08838834764831845 : 1.0);
    int src_y = is_k * 128 + gy;
    out0 = texelFetch(uConv, ivec3(uT, src_y, 0), 0) * sc;
    out1 = texelFetch(uConv, ivec3(uT, src_y, 1), 0) * sc;
    out2 = texelFetch(uConv, ivec3(uT, src_y, 2), 0) * sc;
    out3 = texelFetch(uConv, ivec3(uT, src_y, 3), 0) * sc;
}
)";

// 4b) DeltaNet Delta = beta * (v - sum_dk (S[dk, dv] * decay * k[dk])): [1, 128, 4]
static const char* FS_DN_DELTA = R"(#version 300 es
precision highp float;
precision highp int;
precision mediump sampler2DArray;
precision highp sampler2D;

uniform sampler2DArray uS;    // [128, 128, 4]
uniform sampler2DArray uQK;   // [2, 128, 4]
uniform sampler2DArray uConv; // [L, 384, 4]
uniform sampler2DArray uA;    // [L, 1, 4]
uniform sampler2DArray uB;    // [L, 1, 4]
uniform sampler2D uParams;    // [40, 18]
uniform int uT;
uniform int uLaIdx;

layout(location = 0) out vec4 out0;
layout(location = 1) out vec4 out1;
layout(location = 2) out vec4 out2;
layout(location = 3) out vec4 out3;

float pick(vec4 v, int i) { return (i==0)?v.x:((i==1)?v.y:((i==2)?v.z:v.w)); }

void main() {
    int gy = int(gl_FragCoord.y); // h*8 + dv_g
    int h  = gy >> 3;
    int hl = h >> 2;
    int hc = h & 3;
    float av = pick(texelFetch(uA, ivec3(uT, 0, hl), 0), hc) + pick(texelFetch(uParams, ivec2(4 + hl, uLaIdx), 0), hc);
    float negA = pick(texelFetch(uParams, ivec2(hl, uLaIdx), 0), hc);
    float sp = (av > 20.0) ? av : log(1.0 + exp(av));
    float decay = exp(negA * sp);
    float bv = pick(texelFetch(uB, ivec3(uT, 0, hl), 0), hc);
    float beta = 1.0 / (1.0 + exp(-bv));

    vec4 vp0 = vec4(0.0), vp1 = vec4(0.0), vp2 = vec4(0.0), vp3 = vec4(0.0);
    int hb = h * 8;
    for (int dkg = 0; dkg < 8; dkg++) {
        for (int l = 0; l < 4; l++) {
            vec4 kv = texelFetch(uQK, ivec3(1, hb + dkg, l), 0);
            int dk0 = dkg * 16 + l * 4;
            vp0 += texelFetch(uS, ivec3(dk0 + 0, gy, 0), 0) * kv.x + texelFetch(uS, ivec3(dk0 + 1, gy, 0), 0) * kv.y
                 + texelFetch(uS, ivec3(dk0 + 2, gy, 0), 0) * kv.z + texelFetch(uS, ivec3(dk0 + 3, gy, 0), 0) * kv.w;
            vp1 += texelFetch(uS, ivec3(dk0 + 0, gy, 1), 0) * kv.x + texelFetch(uS, ivec3(dk0 + 1, gy, 1), 0) * kv.y
                 + texelFetch(uS, ivec3(dk0 + 2, gy, 1), 0) * kv.z + texelFetch(uS, ivec3(dk0 + 3, gy, 1), 0) * kv.w;
            vp2 += texelFetch(uS, ivec3(dk0 + 0, gy, 2), 0) * kv.x + texelFetch(uS, ivec3(dk0 + 1, gy, 2), 0) * kv.y
                 + texelFetch(uS, ivec3(dk0 + 2, gy, 2), 0) * kv.z + texelFetch(uS, ivec3(dk0 + 3, gy, 2), 0) * kv.w;
            vp3 += texelFetch(uS, ivec3(dk0 + 0, gy, 3), 0) * kv.x + texelFetch(uS, ivec3(dk0 + 1, gy, 3), 0) * kv.y
                 + texelFetch(uS, ivec3(dk0 + 2, gy, 3), 0) * kv.z + texelFetch(uS, ivec3(dk0 + 3, gy, 3), 0) * kv.w;
        }
    }
    int vy = 256 + gy;
    out0 = beta * (texelFetch(uConv, ivec3(uT, vy, 0), 0) - vp0 * decay);
    out1 = beta * (texelFetch(uConv, ivec3(uT, vy, 1), 0) - vp1 * decay);
    out2 = beta * (texelFetch(uConv, ivec3(uT, vy, 2), 0) - vp2 * decay);
    out3 = beta * (texelFetch(uConv, ivec3(uT, vy, 3), 0) - vp3 * decay);
}
)";

// 4c) DeltaNet Rank-1 State Update S_new = S_old * decay + k[dk] * delta[dv]: [128, 128, 4]
static const char* FS_DN_UPD_S = R"(#version 300 es
precision highp float;
precision highp int;
precision mediump sampler2DArray;
precision highp sampler2D;

uniform sampler2DArray uS;
uniform sampler2DArray uQK;
uniform sampler2DArray uDelta;
uniform sampler2DArray uA;
uniform sampler2D uParams;
uniform int uT;
uniform int uLaIdx;

layout(location = 0) out vec4 out0;
layout(location = 1) out vec4 out1;
layout(location = 2) out vec4 out2;
layout(location = 3) out vec4 out3;

float pick(vec4 v, int i) { return (i==0)?v.x:((i==1)?v.y:((i==2)?v.z:v.w)); }

void main() {
    int dk = int(gl_FragCoord.x); // 0..127
    int gy = int(gl_FragCoord.y); // h*8 + dv_g
    int h  = gy >> 3;
    int hl = h >> 2;
    int hc = h & 3;
    float av = pick(texelFetch(uA, ivec3(uT, 0, hl), 0), hc) + pick(texelFetch(uParams, ivec2(4 + hl, uLaIdx), 0), hc);
    float negA = pick(texelFetch(uParams, ivec2(hl, uLaIdx), 0), hc);
    float sp = (av > 20.0) ? av : log(1.0 + exp(av));
    float decay = exp(negA * sp);

    float kval = pick(texelFetch(uQK, ivec3(1, h * 8 + (dk >> 4), (dk >> 2) & 3), 0), dk & 3);
    out0 = texelFetch(uS, ivec3(dk, gy, 0), 0) * decay + kval * texelFetch(uDelta, ivec3(0, gy, 0), 0);
    out1 = texelFetch(uS, ivec3(dk, gy, 1), 0) * decay + kval * texelFetch(uDelta, ivec3(0, gy, 1), 0);
    out2 = texelFetch(uS, ivec3(dk, gy, 2), 0) * decay + kval * texelFetch(uDelta, ivec3(0, gy, 2), 0);
    out3 = texelFetch(uS, ivec3(dk, gy, 3), 0) * decay + kval * texelFetch(uDelta, ivec3(0, gy, 3), 0);
}
)";

// 4d) DeltaNet Output o_raw = sum_dk (S_new[dk, dv] * q[dk]): [1, 128, 4]
static const char* FS_DN_OUT = R"(#version 300 es
precision highp float;
precision highp int;
precision mediump sampler2DArray;

uniform sampler2DArray uS;
uniform sampler2DArray uQK;

layout(location = 0) out vec4 out0;
layout(location = 1) out vec4 out1;
layout(location = 2) out vec4 out2;
layout(location = 3) out vec4 out3;

void main() {
    int gy = int(gl_FragCoord.y);
    int hb = (gy >> 3) * 8;
    vec4 o0 = vec4(0.0), o1 = vec4(0.0), o2 = vec4(0.0), o3 = vec4(0.0);
    for (int dkg = 0; dkg < 8; dkg++) {
        for (int l = 0; l < 4; l++) {
            vec4 qv = texelFetch(uQK, ivec3(0, hb + dkg, l), 0);
            int dk0 = dkg * 16 + l * 4;
            o0 += texelFetch(uS, ivec3(dk0 + 0, gy, 0), 0) * qv.x + texelFetch(uS, ivec3(dk0 + 1, gy, 0), 0) * qv.y
                + texelFetch(uS, ivec3(dk0 + 2, gy, 0), 0) * qv.z + texelFetch(uS, ivec3(dk0 + 3, gy, 0), 0) * qv.w;
            o1 += texelFetch(uS, ivec3(dk0 + 0, gy, 1), 0) * qv.x + texelFetch(uS, ivec3(dk0 + 1, gy, 1), 0) * qv.y
                + texelFetch(uS, ivec3(dk0 + 2, gy, 1), 0) * qv.z + texelFetch(uS, ivec3(dk0 + 3, gy, 1), 0) * qv.w;
            o2 += texelFetch(uS, ivec3(dk0 + 0, gy, 2), 0) * qv.x + texelFetch(uS, ivec3(dk0 + 1, gy, 2), 0) * qv.y
                + texelFetch(uS, ivec3(dk0 + 2, gy, 2), 0) * qv.z + texelFetch(uS, ivec3(dk0 + 3, gy, 2), 0) * qv.w;
            o3 += texelFetch(uS, ivec3(dk0 + 0, gy, 3), 0) * qv.x + texelFetch(uS, ivec3(dk0 + 1, gy, 3), 0) * qv.y
                + texelFetch(uS, ivec3(dk0 + 2, gy, 3), 0) * qv.z + texelFetch(uS, ivec3(dk0 + 3, gy, 3), 0) * qv.w;
        }
    }
    out0 = o0; out1 = o1; out2 = o2; out3 = o3;
}
)";

// 4e) DeltaNet Per-Head RMSNorm(128) * SiLU(z) -> viewport(t, 0, 1, 128) into t_attn_out
static const char* FS_DN_NORMZ = R"(#version 300 es
precision highp float;
precision highp int;
precision mediump sampler2DArray;
precision highp sampler2D;

uniform sampler2DArray uRaw; // [1, 128, 4]
uniform sampler2DArray uZ;   // [L, 128, 4]
uniform sampler2D uParams;   // [40, 18]: cols 8..39 = la_norm[128]
uniform int uT;
uniform int uLaIdx;

layout(location = 0) out vec4 out0;
layout(location = 1) out vec4 out1;
layout(location = 2) out vec4 out2;
layout(location = 3) out vec4 out3;

vec4 silu(vec4 v) { return v / (vec4(1.0) + exp(clamp(-v, vec4(-20.0), vec4(20.0)))); }

void main() {
    int gy  = int(gl_FragCoord.y); // h*8 + dv_g
    int hb  = (gy >> 3) * 8;
    int dvg = gy & 7;
    float ss = 0.0;
    for (int d = 0; d < 8; d++) {
        vec4 v0 = texelFetch(uRaw, ivec3(0, hb + d, 0), 0);
        vec4 v1 = texelFetch(uRaw, ivec3(0, hb + d, 1), 0);
        vec4 v2 = texelFetch(uRaw, ivec3(0, hb + d, 2), 0);
        vec4 v3 = texelFetch(uRaw, ivec3(0, hb + d, 3), 0);
        ss += dot(v0, v0) + dot(v1, v1) + dot(v2, v2) + dot(v3, v3);
    }
    float inv = inversesqrt(ss * (1.0 / 128.0) + 1e-6);
    int nw0 = 8 + dvg * 4;
    out0 = texelFetch(uRaw, ivec3(0, gy, 0), 0) * inv * texelFetch(uParams, ivec2(nw0 + 0, uLaIdx), 0) * silu(texelFetch(uZ, ivec3(uT, gy, 0), 0));
    out1 = texelFetch(uRaw, ivec3(0, gy, 1), 0) * inv * texelFetch(uParams, ivec2(nw0 + 1, uLaIdx), 0) * silu(texelFetch(uZ, ivec3(uT, gy, 1), 0));
    out2 = texelFetch(uRaw, ivec3(0, gy, 2), 0) * inv * texelFetch(uParams, ivec2(nw0 + 2, uLaIdx), 0) * silu(texelFetch(uZ, ivec3(uT, gy, 2), 0));
    out3 = texelFetch(uRaw, ivec3(0, gy, 3), 0) * inv * texelFetch(uParams, ivec2(nw0 + 3, uLaIdx), 0) * silu(texelFetch(uZ, ivec3(uT, gy, 3), 0));
}
)";

// 5a) Full GQA Q Prep: extract Q from q_proj[L, 256, 4] (stride 32 groups/head) + RMSNorm(256) + Partial RoPE(64)
static const char* FS_QK_Q = R"(#version 300 es
precision highp float;
precision highp int;
precision mediump sampler2DArray;
precision highp sampler2D;

uniform sampler2DArray uQkv; // [L, 256, 4] (8 heads x 32 groups: 0..15=Q, 16..31=Gate)
uniform sampler2D uNorm;     // [256, rows]
uniform sampler2D uInvF;     // [8, 1]
uniform int uNormRow;
uniform int uStartPos;

layout(location = 0) out vec4 out0;
layout(location = 1) out vec4 out1;
layout(location = 2) out vec4 out2;
layout(location = 3) out vec4 out3;

void main() {
    int t   = int(gl_FragCoord.x);
    int gy  = int(gl_FragCoord.y); // h*16 + dg (0..127)
    int h   = gy >> 4;
    int dg  = gy & 15;
    int src_hb = h * 32;

    float ss = 0.0;
    for (int d = 0; d < 16; d++) {
        vec4 v0 = texelFetch(uQkv, ivec3(t, src_hb + d, 0), 0);
        vec4 v1 = texelFetch(uQkv, ivec3(t, src_hb + d, 1), 0);
        vec4 v2 = texelFetch(uQkv, ivec3(t, src_hb + d, 2), 0);
        vec4 v3 = texelFetch(uQkv, ivec3(t, src_hb + d, 3), 0);
        ss += dot(v0, v0) + dot(v1, v1) + dot(v2, v2) + dot(v3, v3);
    }
    float inv = inversesqrt(ss * (1.0 / 256.0) + 1e-6);

    vec4 x0 = texelFetch(uQkv, ivec3(t, src_hb + dg, 0), 0) * inv * texelFetch(uNorm, ivec2(dg * 4 + 0, uNormRow), 0);
    vec4 x1 = texelFetch(uQkv, ivec3(t, src_hb + dg, 1), 0) * inv * texelFetch(uNorm, ivec2(dg * 4 + 1, uNormRow), 0);
    vec4 x2 = texelFetch(uQkv, ivec3(t, src_hb + dg, 2), 0) * inv * texelFetch(uNorm, ivec2(dg * 4 + 2, uNormRow), 0);
    vec4 x3 = texelFetch(uQkv, ivec3(t, src_hb + dg, 3), 0) * inv * texelFetch(uNorm, ivec2(dg * 4 + 3, uNormRow), 0);

    if (dg < 4) {
        int pair_dg = dg ^ 2; // 0<->2, 1<->3
        int inv_off = (dg & 1) * 4;
        float pos = float(uStartPos + t);
        vec4 p0 = texelFetch(uQkv, ivec3(t, src_hb + pair_dg, 0), 0) * inv * texelFetch(uNorm, ivec2(pair_dg * 4 + 0, uNormRow), 0);
        vec4 p1 = texelFetch(uQkv, ivec3(t, src_hb + pair_dg, 1), 0) * inv * texelFetch(uNorm, ivec2(pair_dg * 4 + 1, uNormRow), 0);
        vec4 p2 = texelFetch(uQkv, ivec3(t, src_hb + pair_dg, 2), 0) * inv * texelFetch(uNorm, ivec2(pair_dg * 4 + 2, uNormRow), 0);
        vec4 p3 = texelFetch(uQkv, ivec3(t, src_hb + pair_dg, 3), 0) * inv * texelFetch(uNorm, ivec2(pair_dg * 4 + 3, uNormRow), 0);
        vec4 a0 = pos * texelFetch(uInvF, ivec2(inv_off + 0, 0), 0);
        vec4 a1 = pos * texelFetch(uInvF, ivec2(inv_off + 1, 0), 0);
        vec4 a2 = pos * texelFetch(uInvF, ivec2(inv_off + 2, 0), 0);
        vec4 a3 = pos * texelFetch(uInvF, ivec2(inv_off + 3, 0), 0);
        if (dg < 2) {
            x0 = x0 * cos(a0) - p0 * sin(a0);
            x1 = x1 * cos(a1) - p1 * sin(a1);
            x2 = x2 * cos(a2) - p2 * sin(a2);
            x3 = x3 * cos(a3) - p3 * sin(a3);
        } else {
            x0 = x0 * cos(a0) + p0 * sin(a0);
            x1 = x1 * cos(a1) + p1 * sin(a1);
            x2 = x2 * cos(a2) + p2 * sin(a2);
            x3 = x3 * cos(a3) + p3 * sin(a3);
        }
    }
    out0 = x0; out1 = x1; out2 = x2; out3 = x3;
}
)";

// 5b) Full GQA K Prep -> drawn directly into k_cache[fa] with viewport(start_pos, 0, L, 32)!
static const char* FS_QK_K = R"(#version 300 es
precision highp float;
precision highp int;
precision mediump sampler2DArray;
precision highp sampler2D;

uniform sampler2DArray uK;   // [L, 32, 4] (2 heads x 16 groups)
uniform sampler2D uNorm;
uniform sampler2D uInvF;
uniform int uNormRow;
uniform int uStartPos;

layout(location = 0) out vec4 out0;
layout(location = 1) out vec4 out1;
layout(location = 2) out vec4 out2;
layout(location = 3) out vec4 out3;

void main() {
    int pos_i = int(gl_FragCoord.x); // viewport starts at uStartPos!
    int t     = pos_i - uStartPos;
    int gy    = int(gl_FragCoord.y); // h*16 + dg (0..31)
    int h     = gy >> 4;
    int dg    = gy & 15;
    int hb    = h * 16;

    float ss = 0.0;
    for (int d = 0; d < 16; d++) {
        vec4 v0 = texelFetch(uK, ivec3(t, hb + d, 0), 0);
        vec4 v1 = texelFetch(uK, ivec3(t, hb + d, 1), 0);
        vec4 v2 = texelFetch(uK, ivec3(t, hb + d, 2), 0);
        vec4 v3 = texelFetch(uK, ivec3(t, hb + d, 3), 0);
        ss += dot(v0, v0) + dot(v1, v1) + dot(v2, v2) + dot(v3, v3);
    }
    float inv = inversesqrt(ss * (1.0 / 256.0) + 1e-6);

    vec4 x0 = texelFetch(uK, ivec3(t, hb + dg, 0), 0) * inv * texelFetch(uNorm, ivec2(dg * 4 + 0, uNormRow), 0);
    vec4 x1 = texelFetch(uK, ivec3(t, hb + dg, 1), 0) * inv * texelFetch(uNorm, ivec2(dg * 4 + 1, uNormRow), 0);
    vec4 x2 = texelFetch(uK, ivec3(t, hb + dg, 2), 0) * inv * texelFetch(uNorm, ivec2(dg * 4 + 2, uNormRow), 0);
    vec4 x3 = texelFetch(uK, ivec3(t, hb + dg, 3), 0) * inv * texelFetch(uNorm, ivec2(dg * 4 + 3, uNormRow), 0);

    if (dg < 4) {
        int pair_dg = dg ^ 2;
        int inv_off = (dg & 1) * 4;
        float pos = float(pos_i);
        vec4 p0 = texelFetch(uK, ivec3(t, hb + pair_dg, 0), 0) * inv * texelFetch(uNorm, ivec2(pair_dg * 4 + 0, uNormRow), 0);
        vec4 p1 = texelFetch(uK, ivec3(t, hb + pair_dg, 1), 0) * inv * texelFetch(uNorm, ivec2(pair_dg * 4 + 1, uNormRow), 0);
        vec4 p2 = texelFetch(uK, ivec3(t, hb + pair_dg, 2), 0) * inv * texelFetch(uNorm, ivec2(pair_dg * 4 + 2, uNormRow), 0);
        vec4 p3 = texelFetch(uK, ivec3(t, hb + pair_dg, 3), 0) * inv * texelFetch(uNorm, ivec2(pair_dg * 4 + 3, uNormRow), 0);
        vec4 a0 = pos * texelFetch(uInvF, ivec2(inv_off + 0, 0), 0);
        vec4 a1 = pos * texelFetch(uInvF, ivec2(inv_off + 1, 0), 0);
        vec4 a2 = pos * texelFetch(uInvF, ivec2(inv_off + 2, 0), 0);
        vec4 a3 = pos * texelFetch(uInvF, ivec2(inv_off + 3, 0), 0);
        if (dg < 2) {
            x0 = x0 * cos(a0) - p0 * sin(a0);
            x1 = x1 * cos(a1) - p1 * sin(a1);
            x2 = x2 * cos(a2) - p2 * sin(a2);
            x3 = x3 * cos(a3) - p3 * sin(a3);
        } else {
            x0 = x0 * cos(a0) + p0 * sin(a0);
            x1 = x1 * cos(a1) + p1 * sin(a1);
            x2 = x2 * cos(a2) + p2 * sin(a2);
            x3 = x3 * cos(a3) + p3 * sin(a3);
        }
    }
    out0 = x0; out1 = x1; out2 = x2; out3 = x3;
}
)";

// 5c) Copy MRT4 (for writing V into v_cache at viewport(start_pos, 0, L, 32))
static const char* FS_COPY = R"(#version 300 es
precision highp float;
precision highp int;
precision mediump sampler2DArray;

uniform sampler2DArray uIn;
uniform int uXOff;

layout(location = 0) out vec4 out0;
layout(location = 1) out vec4 out1;
layout(location = 2) out vec4 out2;
layout(location = 3) out vec4 out3;

void main() {
    int x = int(gl_FragCoord.x) - uXOff;
    int y = int(gl_FragCoord.y);
    out0 = texelFetch(uIn, ivec3(x, y, 0), 0);
    out1 = texelFetch(uIn, ivec3(x, y, 1), 0);
    out2 = texelFetch(uIn, ivec3(x, y, 2), 0);
    out3 = texelFetch(uIn, ivec3(x, y, 3), 0);
}
)";

// 5d) Full GQA Attention (8 Q / 2 KV, head_dim=256) + Online Softmax + Fused * sigmoid(Gate): [L, 128, 4]
static const char* FS_GQA_ATTN = R"(#version 300 es
precision highp float;
precision highp int;
precision mediump sampler2DArray;

uniform sampler2DArray uQ;   // [L, 128, 4]
uniform sampler2DArray uQkv; // [L, 256, 4]: Gate at h*32 + 16 + dg
uniform sampler2DArray uKC;  // [max_seq, 32, 4]
uniform sampler2DArray uVC;  // [max_seq, 32, 4]
uniform int uStartPos;

layout(location = 0) out vec4 out0;
layout(location = 1) out vec4 out1;
layout(location = 2) out vec4 out2;
layout(location = 3) out vec4 out3;

void main() {
    int t   = int(gl_FragCoord.x);
    int gy  = int(gl_FragCoord.y); // h*16 + dg (0..127)
    int h   = gy >> 4;
    int dg  = gy & 15;
    int kvh = h >> 2;
    int qhb = h * 16;
    int khb = kvh * 16;
    int total_k = uStartPos + t + 1;

    float m_max = -1e30;
    float l_sum = 0.0;
    vec4 a0 = vec4(0.0), a1 = vec4(0.0), a2 = vec4(0.0), a3 = vec4(0.0);

    for (int s = 0; s < total_k; s++) {
        float sc = 0.0;
        for (int d = 0; d < 16; d++) {
            sc += dot(texelFetch(uQ, ivec3(t, qhb + d, 0), 0), texelFetch(uKC, ivec3(s, khb + d, 0), 0));
            sc += dot(texelFetch(uQ, ivec3(t, qhb + d, 1), 0), texelFetch(uKC, ivec3(s, khb + d, 1), 0));
            sc += dot(texelFetch(uQ, ivec3(t, qhb + d, 2), 0), texelFetch(uKC, ivec3(s, khb + d, 2), 0));
            sc += dot(texelFetch(uQ, ivec3(t, qhb + d, 3), 0), texelFetch(uKC, ivec3(s, khb + d, 3), 0));
        }
        sc *= 0.0625;
        float m_new = max(m_max, sc);
        float alpha = exp(m_max - m_new);
        float p = exp(sc - m_new);
        l_sum = l_sum * alpha + p;
        a0 = a0 * alpha + p * texelFetch(uVC, ivec3(s, khb + dg, 0), 0);
        a1 = a1 * alpha + p * texelFetch(uVC, ivec3(s, khb + dg, 1), 0);
        a2 = a2 * alpha + p * texelFetch(uVC, ivec3(s, khb + dg, 2), 0);
        a3 = a3 * alpha + p * texelFetch(uVC, ivec3(s, khb + dg, 3), 0);
        m_max = m_new;
    }

    float inv_l = 1.0 / l_sum;
    int gate_y = h * 32 + 16 + dg;
    vec4 g0 = texelFetch(uQkv, ivec3(t, gate_y, 0), 0);
    vec4 g1 = texelFetch(uQkv, ivec3(t, gate_y, 1), 0);
    vec4 g2 = texelFetch(uQkv, ivec3(t, gate_y, 2), 0);
    vec4 g3 = texelFetch(uQkv, ivec3(t, gate_y, 3), 0);
    out0 = (a0 * inv_l) / (vec4(1.0) + exp(clamp(-g0, vec4(-20.0), vec4(20.0))));
    out1 = (a1 * inv_l) / (vec4(1.0) + exp(clamp(-g1, vec4(-20.0), vec4(20.0))));
    out2 = (a2 * inv_l) / (vec4(1.0) + exp(clamp(-g2, vec4(-20.0), vec4(20.0))));
    out3 = (a3 * inv_l) / (vec4(1.0) + exp(clamp(-g3, vec4(-20.0), vec4(20.0))));
}
)";

// 6) SwiGLU MRT4: [L, 224, 4]
static const char* FS_SWIGLU = R"(#version 300 es
precision highp float;
precision highp int;
precision mediump sampler2DArray;

uniform sampler2DArray uGate;
uniform sampler2DArray uUp;

layout(location = 0) out vec4 out0;
layout(location = 1) out vec4 out1;
layout(location = 2) out vec4 out2;
layout(location = 3) out vec4 out3;

vec4 silu(vec4 v) { return v / (vec4(1.0) + exp(clamp(-v, vec4(-20.0), vec4(20.0)))); }

void main() {
    int x = int(gl_FragCoord.x);
    int y = int(gl_FragCoord.y);
    out0 = silu(texelFetch(uGate, ivec3(x, y, 0), 0)) * texelFetch(uUp, ivec3(x, y, 0), 0);
    out1 = silu(texelFetch(uGate, ivec3(x, y, 1), 0)) * texelFetch(uUp, ivec3(x, y, 1), 0);
    out2 = silu(texelFetch(uGate, ivec3(x, y, 2), 0)) * texelFetch(uUp, ivec3(x, y, 2), 0);
    out3 = silu(texelFetch(uGate, ivec3(x, y, 3), 0)) * texelFetch(uUp, ivec3(x, y, 3), 0);
}
)";

// 7) GPU Argmax over t_logits [32, 485, 4] -> [32, 1] RGBA32F (best_val, float(best_idx), 0, 0)
static const char* FS_ARGMAX = R"(#version 300 es
precision highp float;
precision highp int;
precision mediump sampler2DArray;

uniform sampler2DArray uLogits;
uniform int uH; // 485

layout(location = 0) out vec4 out0;

void main() {
    int tx = int(gl_FragCoord.x); // 0..31
    int base_tok = tx * (uH * 16);
    float best_v = -1e30;
    int best_i = base_tok;
    for (int gy = 0; gy < uH; gy++) {
        int r0 = base_tok + gy * 16;
        for (int l = 0; l < 4; l++) {
            vec4 v = texelFetch(uLogits, ivec3(tx, gy, l), 0);
            int i0 = r0 + l * 4;
            if (v.x > best_v) { best_v = v.x; best_i = i0 + 0; }
            if (v.y > best_v) { best_v = v.y; best_i = i0 + 1; }
            if (v.z > best_v) { best_v = v.z; best_i = i0 + 2; }
            if (v.w > best_v) { best_v = v.w; best_i = i0 + 3; }
        }
    }
    out0 = vec4(best_v, float(best_i), 0.0, 0.0);
}
)";

static GLuint mk_tex2d(int w, int h, GLenum ifmt, GLenum fmt, GLenum type, const void* data) {
    GLuint t = 0;
    glGenTextures(1, &t);
    glBindTexture(GL_TEXTURE_2D, t);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
    glPixelStorei(GL_UNPACK_ALIGNMENT, 1);
    glTexImage2D(GL_TEXTURE_2D, 0, ifmt, w, h, 0, fmt, type, data);
    return t;
}

} // namespace

Qwen35GlesRuntime::~Qwen35GlesRuntime() { destroy(); }

bool Qwen35GlesRuntime::compile_prog(const char* vs_src, const char* fs_src, GLuint& out_prog) {
    auto comp = [](GLenum type, const char* src) -> GLuint {
        GLuint s = glCreateShader(type);
        glShaderSource(s, 1, &src, nullptr);
        glCompileShader(s);
        GLint ok = 0;
        glGetShaderiv(s, GL_COMPILE_STATUS, &ok);
        if (!ok) {
            char log[1024];
            glGetShaderInfoLog(s, sizeof(log), nullptr, log);
            fprintf(stderr, "GLES shader compile err:\n%s\n", log);
            glDeleteShader(s);
            return 0;
        }
        return s;
    };
    GLuint vs = comp(GL_VERTEX_SHADER, vs_src);
    GLuint fs = comp(GL_FRAGMENT_SHADER, fs_src);
    if (!vs || !fs) {
        if (vs) glDeleteShader(vs);
        if (fs) glDeleteShader(fs);
        return false;
    }
    GLuint p = glCreateProgram();
    glAttachShader(p, vs);
    glAttachShader(p, fs);
    glLinkProgram(p);
    glDeleteShader(vs);
    glDeleteShader(fs);
    GLint ok = 0;
    glGetProgramiv(p, GL_LINK_STATUS, &ok);
    if (!ok) {
        char log[1024];
        glGetProgramInfoLog(p, sizeof(log), nullptr, log);
        fprintf(stderr, "GLES link err:\n%s\n", log);
        glDeleteProgram(p);
        return false;
    }
    out_prog = p;
    return true;
}

Qwen35GlesRuntime::TexFbo Qwen35GlesRuntime::create_arr_fbo(int w, int h, GLenum ifmt, GLenum type) {
    TexFbo tf;
    tf.w = w;
    tf.h = h;
    glGenTextures(1, &tf.tex);
    glBindTexture(GL_TEXTURE_2D_ARRAY, tf.tex);
    glTexParameteri(GL_TEXTURE_2D_ARRAY, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D_ARRAY, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D_ARRAY, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D_ARRAY, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
    glTexImage3D(GL_TEXTURE_2D_ARRAY, 0, ifmt, w, h, 4, 0, GL_RGBA, type, nullptr);

    glGenFramebuffers(1, &tf.fbo);
    glBindFramebuffer(GL_FRAMEBUFFER, tf.fbo);
    for (int l = 0; l < 4; l++) {
        glFramebufferTextureLayer(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0 + l, tf.tex, 0, l);
    }
    glDrawBuffers(4, kDrawBufs4);
    GLenum st = glCheckFramebufferStatus(GL_FRAMEBUFFER);
    if (st != GL_FRAMEBUFFER_COMPLETE) {
        fprintf(stderr, "GLES MRT4 FBO incomplete (%dx%d): 0x%x\n", w, h, st);
    }
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    return tf;
}

void Qwen35GlesRuntime::destroy_arr_fbo(TexFbo& tf) {
    if (tf.fbo) { glDeleteFramebuffers(1, &tf.fbo); tf.fbo = 0; }
    if (tf.tex) { glDeleteTextures(1, &tf.tex); tf.tex = 0; }
    tf.w = tf.h = 0;
}

Qwen35GlesRuntime::GlQ4 Qwen35GlesRuntime::upload_q4(const Q4Linear& src, int tiles) {
    GlQ4 q;
    q.M = src.out_c;
    q.K = src.in_c;
    q.tiles = tiles;
    int rows_per_tile = src.out_c / tiles;
    int row_bytes = src.in_c / 2;       // K/2 bytes = (K/8) RGBA8UI texels
    int row_groups = src.in_c / 64;     // K/64 RG16F texels

    const uint8_t* w_base = model_->weight_base() + src.q4_off;
    const float* a_base = reinterpret_cast<const float*>(model_->weight_base() + src.alpha_off);

    if (tiles == 1) {
        q.tex_w = mk_tex2d(src.in_c / 8, src.out_c, GL_RGBA8UI, GL_RGBA_INTEGER, GL_UNSIGNED_BYTE, w_base);
        std::vector<uint16_t> zs(size_t(src.out_c) * row_groups * 2);
        for (size_t i = 0; i < size_t(src.out_c) * row_groups; i++) {
            float off = a_base[i * 2 + 0];
            float sc  = a_base[i * 2 + 1];
            zs[i * 2 + 0] = f32_to_f16(off - 8.0f * sc);
            zs[i * 2 + 1] = f32_to_f16(sc);
        }
        q.tex_zs = mk_tex2d(row_groups, src.out_c, GL_RG16F, GL_RG, GL_HALF_FLOAT, zs.data());
    } else {
        // Fold M = tiles * rows_per_tile into width = tiles * (K/8), height = rows_per_tile
        int tex_w_bytes = tiles * row_bytes;
        std::vector<uint8_t> w_pack(size_t(rows_per_tile) * tex_w_bytes);
        std::vector<uint16_t> zs_pack(size_t(rows_per_tile) * tiles * row_groups * 2);
        for (int tx = 0; tx < tiles; tx++) {
            for (int ry = 0; ry < rows_per_tile; ry++) {
                int r = tx * rows_per_tile + ry;
                memcpy(w_pack.data() + size_t(ry) * tex_w_bytes + size_t(tx) * row_bytes,
                       w_base + size_t(r) * row_bytes, row_bytes);
                uint16_t* zd = zs_pack.data() + (size_t(ry) * tiles + tx) * row_groups * 2;
                const float* as = a_base + size_t(r) * row_groups * 2;
                for (int g = 0; g < row_groups; g++) {
                    float off = as[g * 2 + 0];
                    float sc  = as[g * 2 + 1];
                    zd[g * 2 + 0] = f32_to_f16(off - 8.0f * sc);
                    zd[g * 2 + 1] = f32_to_f16(sc);
                }
            }
        }
        q.tex_w = mk_tex2d(tiles * (src.in_c / 8), rows_per_tile, GL_RGBA8UI, GL_RGBA_INTEGER, GL_UNSIGNED_BYTE, w_pack.data());
        q.tex_zs = mk_tex2d(tiles * row_groups, rows_per_tile, GL_RG16F, GL_RG, GL_HALF_FLOAT, zs_pack.data());
    }
    return q;
}

void Qwen35GlesRuntime::destroy_q4(GlQ4& q) {
    if (q.tex_w) { glDeleteTextures(1, &q.tex_w); q.tex_w = 0; }
    if (q.tex_zs) { glDeleteTextures(1, &q.tex_zs); q.tex_zs = 0; }
}

bool Qwen35GlesRuntime::init(const Qwen35Model& model, int max_seq, int max_prefill) {
    destroy();
    model_ = &model;
    max_seq_ = max_seq;
    max_prefill_ = max_prefill;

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
    EGLint num = 0;
    if (eglChooseConfig(dpy_, cfg_attrs, &cfg, 1, &num) != EGL_TRUE || num < 1) { destroy(); return false; }
    const EGLint pb_attrs[] = { EGL_WIDTH, 1, EGL_HEIGHT, 1, EGL_NONE };
    surf_ = eglCreatePbufferSurface(dpy_, cfg, pb_attrs);
    if (surf_ == EGL_NO_SURFACE) { destroy(); return false; }
    const EGLint ctx_attrs[] = { EGL_CONTEXT_CLIENT_VERSION, 3, EGL_NONE };
    ctx_ = eglCreateContext(dpy_, cfg, EGL_NO_CONTEXT, ctx_attrs);
    if (ctx_ == EGL_NO_CONTEXT) { destroy(); return false; }

    {
        EglGuard guard(dpy_, surf_, ctx_);
        if (!guard.ok) { destroy(); return false; }

        const char* r = reinterpret_cast<const char*>(glGetString(GL_RENDERER));
        renderer_ = (r && *r) ? std::string(r) : "OpenGL ES 3.0";

        glGenVertexArrays(1, &vao_);
        glBindVertexArray(vao_);
        glGenFramebuffers(1, &fbo_read_);
        glDisable(GL_DEPTH_TEST);
        glDisable(GL_BLEND);

        // Compile all programs
        if (!compile_prog(VS_FULLSCREEN, FS_Q4_LINEAR, p_q4_)) { destroy(); return false; }
        u_q4_in_       = glGetUniformLocation(p_q4_, "uIn");
        u_q4_res_      = glGetUniformLocation(p_q4_, "uRes");
        u_q4_w_        = glGetUniformLocation(p_q4_, "uW");
        u_q4_zs_       = glGetUniformLocation(p_q4_, "uZS");
        u_q4_K_        = glGetUniformLocation(p_q4_, "uK");
        u_q4_add_res_  = glGetUniformLocation(p_q4_, "uAddRes");
        u_q4_lm_tiles_ = glGetUniformLocation(p_q4_, "uLmTiles");
        u_q4_in_toff_  = glGetUniformLocation(p_q4_, "uInTOff");
        u_q4_splitk_   = glGetUniformLocation(p_q4_, "uSplitK");

        if (!compile_prog(VS_FULLSCREEN, FS_REDUCE_K, p_reduce_k_)) { destroy(); return false; }
        u_rk_in_      = glGetUniformLocation(p_reduce_k_, "uIn");
        u_rk_res_     = glGetUniformLocation(p_reduce_k_, "uRes");
        u_rk_S_       = glGetUniformLocation(p_reduce_k_, "uS");
        u_rk_add_res_ = glGetUniformLocation(p_reduce_k_, "uAddRes");

        if (!compile_prog(VS_FULLSCREEN, FS_RMSNORM, p_rms_)) { destroy(); return false; }
        u_rms_in_   = glGetUniformLocation(p_rms_, "uIn");
        u_rms_w_    = glGetUniformLocation(p_rms_, "uW");
        u_rms_row_  = glGetUniformLocation(p_rms_, "uRow");
        u_rms_toff_ = glGetUniformLocation(p_rms_, "uTOff");

        if (!compile_prog(VS_FULLSCREEN, FS_CONV1D, p_conv_)) { destroy(); return false; }
        u_conv_qkv_ = glGetUniformLocation(p_conv_, "uQkv");
        u_conv_st_  = glGetUniformLocation(p_conv_, "uState");
        u_conv_w_   = glGetUniformLocation(p_conv_, "uW");
        u_conv_la_  = glGetUniformLocation(p_conv_, "uLaIdx");

        if (!compile_prog(VS_FULLSCREEN, FS_CONV_UPD, p_conv_upd_)) { destroy(); return false; }
        u_cu_qkv_ = glGetUniformLocation(p_conv_upd_, "uQkv");
        u_cu_st_  = glGetUniformLocation(p_conv_upd_, "uState");
        u_cu_L_   = glGetUniformLocation(p_conv_upd_, "uL");

        if (!compile_prog(VS_FULLSCREEN, FS_DN_QK, p_dn_qk_)) { destroy(); return false; }
        u_dnqk_conv_ = glGetUniformLocation(p_dn_qk_, "uConv");
        u_dnqk_t_    = glGetUniformLocation(p_dn_qk_, "uT");

        if (!compile_prog(VS_FULLSCREEN, FS_DN_DELTA, p_dn_delta_)) { destroy(); return false; }
        u_dnd_S_    = glGetUniformLocation(p_dn_delta_, "uS");
        u_dnd_qk_   = glGetUniformLocation(p_dn_delta_, "uQK");
        u_dnd_conv_ = glGetUniformLocation(p_dn_delta_, "uConv");
        u_dnd_a_    = glGetUniformLocation(p_dn_delta_, "uA");
        u_dnd_b_    = glGetUniformLocation(p_dn_delta_, "uB");
        u_dnd_p_    = glGetUniformLocation(p_dn_delta_, "uParams");
        u_dnd_t_    = glGetUniformLocation(p_dn_delta_, "uT");
        u_dnd_la_   = glGetUniformLocation(p_dn_delta_, "uLaIdx");

        if (!compile_prog(VS_FULLSCREEN, FS_DN_UPD_S, p_dn_upd_s_)) { destroy(); return false; }
        u_dns_S_     = glGetUniformLocation(p_dn_upd_s_, "uS");
        u_dns_qk_    = glGetUniformLocation(p_dn_upd_s_, "uQK");
        u_dns_delta_ = glGetUniformLocation(p_dn_upd_s_, "uDelta");
        u_dns_a_     = glGetUniformLocation(p_dn_upd_s_, "uA");
        u_dns_p_     = glGetUniformLocation(p_dn_upd_s_, "uParams");
        u_dns_t_     = glGetUniformLocation(p_dn_upd_s_, "uT");
        u_dns_la_    = glGetUniformLocation(p_dn_upd_s_, "uLaIdx");

        if (!compile_prog(VS_FULLSCREEN, FS_DN_OUT, p_dn_out_)) { destroy(); return false; }
        u_dno_S_  = glGetUniformLocation(p_dn_out_, "uS");
        u_dno_qk_ = glGetUniformLocation(p_dn_out_, "uQK");

        if (!compile_prog(VS_FULLSCREEN, FS_DN_NORMZ, p_dn_normz_)) { destroy(); return false; }
        u_dnnz_raw_ = glGetUniformLocation(p_dn_normz_, "uRaw");
        u_dnnz_z_   = glGetUniformLocation(p_dn_normz_, "uZ");
        u_dnnz_p_   = glGetUniformLocation(p_dn_normz_, "uParams");
        u_dnnz_t_   = glGetUniformLocation(p_dn_normz_, "uT");
        u_dnnz_la_  = glGetUniformLocation(p_dn_normz_, "uLaIdx");

        if (!compile_prog(VS_FULLSCREEN, FS_QK_Q, p_qk_q_)) { destroy(); return false; }
        u_qkq_qkv_  = glGetUniformLocation(p_qk_q_, "uQkv");
        u_qkq_w_    = glGetUniformLocation(p_qk_q_, "uNorm");
        u_qkq_invf_ = glGetUniformLocation(p_qk_q_, "uInvF");
        u_qkq_wrow_ = glGetUniformLocation(p_qk_q_, "uNormRow");
        u_qkq_spos_ = glGetUniformLocation(p_qk_q_, "uStartPos");

        if (!compile_prog(VS_FULLSCREEN, FS_QK_K, p_qk_k_)) { destroy(); return false; }
        u_qkk_k_    = glGetUniformLocation(p_qk_k_, "uK");
        u_qkk_w_    = glGetUniformLocation(p_qk_k_, "uNorm");
        u_qkk_invf_ = glGetUniformLocation(p_qk_k_, "uInvF");
        u_qkk_wrow_ = glGetUniformLocation(p_qk_k_, "uNormRow");
        u_qkk_spos_ = glGetUniformLocation(p_qk_k_, "uStartPos");

        if (!compile_prog(VS_FULLSCREEN, FS_COPY, p_copy_)) { destroy(); return false; }
        u_cp_in_   = glGetUniformLocation(p_copy_, "uIn");
        u_cp_xoff_ = glGetUniformLocation(p_copy_, "uXOff");

        if (!compile_prog(VS_FULLSCREEN, FS_GQA_ATTN, p_gqa_)) { destroy(); return false; }
        u_gqa_q_    = glGetUniformLocation(p_gqa_, "uQ");
        u_gqa_qkv_  = glGetUniformLocation(p_gqa_, "uQkv");
        u_gqa_kc_   = glGetUniformLocation(p_gqa_, "uKC");
        u_gqa_vc_   = glGetUniformLocation(p_gqa_, "uVC");
        u_gqa_spos_ = glGetUniformLocation(p_gqa_, "uStartPos");

        if (!compile_prog(VS_FULLSCREEN, FS_SWIGLU, p_swiglu_)) { destroy(); return false; }
        u_swi_gate_ = glGetUniformLocation(p_swiglu_, "uGate");
        u_swi_up_   = glGetUniformLocation(p_swiglu_, "uUp");

        if (!compile_prog(VS_FULLSCREEN, FS_ARGMAX, p_argmax_)) { destroy(); return false; }
        u_am_logits_ = glGetUniformLocation(p_argmax_, "uLogits");
        u_am_H_      = glGetUniformLocation(p_argmax_, "uH");

        // Pack norms [256 vec4s x num_rows], conv_w [4 x 18*384 x 4], la_params [40 vec4s x 18]
        std::vector<float> norms_rows;
        auto push_norm_row = [&](const std::vector<float>& v) -> int {
            int row = static_cast<int>(norms_rows.size() / 1024);
            norms_rows.resize(size_t(row + 1) * 1024, 0.0f);
            memcpy(norms_rows.data() + size_t(row) * 1024, v.data(), v.size() * sizeof(float));
            return row;
        };

        std::vector<uint16_t> conv_w_f16(size_t(4) * (18 * 384) * 4 * 4, 0); // depth=4, height=18*384, width=4, rgba
        std::vector<float> la_params(size_t(18) * 40 * 4, 0.0f);

        layers_.resize(Qwen35Model::NUM_LAYERS);
        int la_idx = 0, fa_idx = 0;
        for (int i = 0; i < Qwen35Model::NUM_LAYERS; i++) {
            const auto& L = model.layers[i];
            auto& G = layers_[i];
            G.is_full_attn = L.is_full_attn;
            G.input_norm_row = push_norm_row(L.input_norm);
            G.post_attn_norm_row = push_norm_row(L.post_attn_norm);

            if (!L.is_full_attn) {
                G.la_idx = la_idx;
                G.in_proj_qkv = upload_q4(L.in_proj_qkv, 1);
                G.in_proj_a   = upload_q4(L.in_proj_a, 1);
                G.in_proj_b   = upload_q4(L.in_proj_b, 1);
                G.in_proj_z   = upload_q4(L.in_proj_z, 1);
                G.out_proj    = upload_q4(L.out_proj, 1);

                // Pack conv1d_w [6144, 4] into 2D_ARRAY [width=4(k), height=18*384(la*384+gy), depth=4(l)] RGBA16F
                for (int gy = 0; gy < 384; gy++) {
                    for (int l = 0; l < 4; l++) {
                        for (int k = 0; k < 4; k++) {
                            size_t dst_off = ((size_t(l) * (18 * 384) + size_t(la_idx * 384 + gy)) * 4 + k) * 4;
                            for (int lane = 0; lane < 4; lane++) {
                                int d = gy * 16 + l * 4 + lane;
                                conv_w_f16[dst_off + lane] = f32_to_f16(L.conv1d_w[d * 4 + k]);
                            }
                        }
                    }
                }
                float* lp = la_params.data() + size_t(la_idx) * 160;
                memcpy(lp + 0,  L.neg_A.data(),   16 * sizeof(float));
                memcpy(lp + 16, L.dt_bias.data(), 16 * sizeof(float));
                memcpy(lp + 32, L.la_norm.data(), 128 * sizeof(float));
                la_idx++;
            } else {
                G.fa_idx = fa_idx;
                G.q_proj = upload_q4(L.q_proj, 1);
                G.k_proj = upload_q4(L.k_proj, 1);
                G.v_proj = upload_q4(L.v_proj, 1);
                G.o_proj = upload_q4(L.o_proj, 1);
                G.q_norm_row = push_norm_row(L.q_norm);
                G.k_norm_row = push_norm_row(L.k_norm);
                fa_idx++;
            }
            G.gate_proj = upload_q4(L.gate_proj, 1);
            G.up_proj   = upload_q4(L.up_proj, 1);
            G.down_proj = upload_q4(L.down_proj, 1);
        }

        final_norm_row_ = push_norm_row(model.final_norm);
        lm_head_ = upload_q4(model.lm_head, 32); // 248320 = 32 * 7760

        int num_norm_rows = static_cast<int>(norms_rows.size() / 1024);
        tex_norms_ = mk_tex2d(256, num_norm_rows, GL_RGBA32F, GL_RGBA, GL_FLOAT, norms_rows.data());
        tex_la_params_ = mk_tex2d(40, 18, GL_RGBA32F, GL_RGBA, GL_FLOAT, la_params.data());
        tex_invfreq_ = mk_tex2d(8, 1, GL_RGBA32F, GL_RGBA, GL_FLOAT, model.rope_inv_freq);

        glGenTextures(1, &tex_conv_w_);
        glBindTexture(GL_TEXTURE_2D_ARRAY, tex_conv_w_);
        glTexParameteri(GL_TEXTURE_2D_ARRAY, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
        glTexParameteri(GL_TEXTURE_2D_ARRAY, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
        glTexParameteri(GL_TEXTURE_2D_ARRAY, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
        glTexParameteri(GL_TEXTURE_2D_ARRAY, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
        glTexImage3D(GL_TEXTURE_2D_ARRAY, 0, GL_RGBA16F, 4, 18 * 384, 4, 0, GL_RGBA, GL_HALF_FLOAT, conv_w_f16.data());

        glGenTextures(1, &dummy_arr_);
        glBindTexture(GL_TEXTURE_2D_ARRAY, dummy_arr_);
        glTexParameteri(GL_TEXTURE_2D_ARRAY, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
        glTexParameteri(GL_TEXTURE_2D_ARRAY, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
        glTexImage3D(GL_TEXTURE_2D_ARRAY, 0, GL_RGBA16F, 1, 1, 4, 0, GL_RGBA, GL_HALF_FLOAT, nullptr);

        // Persistent state textures (all RGBA16F with dedicated MRT4 FBOs)
        for (int i = 0; i < 18; i++) {
            conv_state_[i] = create_arr_fbo(3, 384);
            rnn_state_[i]  = create_arr_fbo(128, 128);
        }
        conv_state_tmp_ = create_arr_fbo(3, 384);
        rnn_state_tmp_  = create_arr_fbo(128, 128);
        for (int i = 0; i < 6; i++) {
            k_cache_[i] = create_arr_fbo(max_seq_, 32);
            v_cache_[i] = create_arr_fbo(max_seq_, 32);
        }

        // Scratch activation textures
        t_x_        = create_arr_fbo(max_prefill_, 64);
        t_x2_       = create_arr_fbo(max_prefill_, 64);
        t_norm_     = create_arr_fbo(max_prefill_, 64);
        t_qkv_      = create_arr_fbo(max_prefill_, 384);
        t_conv_out_ = create_arr_fbo(max_prefill_, 384);
        t_a_        = create_arr_fbo(max_prefill_, 1);
        t_b_        = create_arr_fbo(max_prefill_, 1);
        t_z_        = create_arr_fbo(max_prefill_, 128);
        t_dn_qk_    = create_arr_fbo(2, 128);
        t_dn_delta_ = create_arr_fbo(1, 128);
        t_dn_raw_   = create_arr_fbo(1, 128);
        t_q_        = create_arr_fbo(max_prefill_, 128);
        t_k_        = create_arr_fbo(max_prefill_, 32);
        t_v_        = create_arr_fbo(max_prefill_, 32);
        t_attn_out_ = create_arr_fbo(max_prefill_, 128);
        t_mlp_gate_ = create_arr_fbo(max_prefill_, 224);
        t_mlp_up_   = create_arr_fbo(max_prefill_, 224);
        t_mlp_act_  = create_arr_fbo(max_prefill_, 224);
        t_splitk_   = create_arr_fbo(8, 384);
        t_logits_   = create_arr_fbo(32, 485);

        tex_argmax_ = mk_tex2d(32, 1, GL_RGBA32F, GL_RGBA, GL_FLOAT, nullptr);
        glGenFramebuffers(1, &fbo_argmax_);
        glBindFramebuffer(GL_FRAMEBUFFER, fbo_argmax_);
        glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, tex_argmax_, 0);
        glBindFramebuffer(GL_FRAMEBUFFER, 0);

        GLenum err = glGetError();
        if (err != GL_NO_ERROR) {
            fprintf(stderr, "GLES init warning: glGetError=0x%x\n", err);
        }
        glFinish();
    }
    reset_state();
    return true;
}

void Qwen35GlesRuntime::clear_arr_fbo(const TexFbo& tf) {
    glBindFramebuffer(GL_FRAMEBUFFER, tf.fbo);
    glViewport(0, 0, tf.w, tf.h);
    glClearColor(0.0f, 0.0f, 0.0f, 0.0f);
    glClear(GL_COLOR_BUFFER_BIT);
}

void Qwen35GlesRuntime::reset_state() {
    if (dpy_ == EGL_NO_DISPLAY) return;
    EglGuard guard(dpy_, surf_, ctx_);
    if (!guard.ok) return;
    for (int i = 0; i < 18; i++) {
        clear_arr_fbo(conv_state_[i]);
        clear_arr_fbo(rnn_state_[i]);
    }
    for (int i = 0; i < 6; i++) {
        clear_arr_fbo(k_cache_[i]);
        clear_arr_fbo(v_cache_[i]);
    }
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    glFinish();
}

void Qwen35GlesRuntime::draw_q4(const GlQ4& W, GLuint in_tex, GLuint res_tex, const TexFbo& dst, int L, bool add_res, int in_t_off) {
    int split_k = (L == 1 && W.tiles == 1) ? 8 : 1;
    int vh = (W.M / W.tiles) / 16;

    glUseProgram(p_q4_);
    glBindFramebuffer(GL_FRAMEBUFFER, (split_k > 1) ? t_splitk_.fbo : dst.fbo);
    int vw = (W.tiles > 1) ? W.tiles : ((split_k > 1) ? split_k : L);
    glViewport(0, 0, vw, vh);

    glActiveTexture(GL_TEXTURE0); glBindTexture(GL_TEXTURE_2D_ARRAY, in_tex);
    glActiveTexture(GL_TEXTURE1); glBindTexture(GL_TEXTURE_2D_ARRAY, (add_res && split_k == 1) ? res_tex : dummy_arr_);
    glActiveTexture(GL_TEXTURE2); glBindTexture(GL_TEXTURE_2D, W.tex_w);
    glActiveTexture(GL_TEXTURE3); glBindTexture(GL_TEXTURE_2D, W.tex_zs);

    glUniform1i(u_q4_in_, 0);
    glUniform1i(u_q4_res_, 1);
    glUniform1i(u_q4_w_, 2);
    glUniform1i(u_q4_zs_, 3);
    glUniform1i(u_q4_K_, W.K);
    glUniform1i(u_q4_add_res_, (add_res && split_k == 1) ? 1 : 0);
    glUniform1i(u_q4_lm_tiles_, (W.tiles > 1) ? 1 : 0);
    glUniform1i(u_q4_in_toff_, in_t_off);
    glUniform1i(u_q4_splitk_, split_k);

    glDrawArrays(GL_TRIANGLES, 0, 3);

    if (split_k > 1) {
        glUseProgram(p_reduce_k_);
        glBindFramebuffer(GL_FRAMEBUFFER, dst.fbo);
        glViewport(0, 0, 1, vh);
        glActiveTexture(GL_TEXTURE0); glBindTexture(GL_TEXTURE_2D_ARRAY, t_splitk_.tex);
        glActiveTexture(GL_TEXTURE1); glBindTexture(GL_TEXTURE_2D_ARRAY, add_res ? res_tex : dummy_arr_);
        glUniform1i(u_rk_in_, 0);
        glUniform1i(u_rk_res_, 1);
        glUniform1i(u_rk_S_, split_k);
        glUniform1i(u_rk_add_res_, add_res ? 1 : 0);
        glDrawArrays(GL_TRIANGLES, 0, 3);
    }
}

void Qwen35GlesRuntime::draw_rmsnorm(GLuint in_tex, const TexFbo& dst, int L, int norm_row, int in_t_off) {
    glUseProgram(p_rms_);
    glBindFramebuffer(GL_FRAMEBUFFER, dst.fbo);
    glViewport(0, 0, L, 64);

    glActiveTexture(GL_TEXTURE0); glBindTexture(GL_TEXTURE_2D_ARRAY, in_tex);
    glActiveTexture(GL_TEXTURE1); glBindTexture(GL_TEXTURE_2D, tex_norms_);

    glUniform1i(u_rms_in_, 0);
    glUniform1i(u_rms_w_, 1);
    glUniform1i(u_rms_row_, norm_row);
    glUniform1i(u_rms_toff_, in_t_off);

    glDrawArrays(GL_TRIANGLES, 0, 3);
}

int Qwen35GlesRuntime::forward(const std::vector<int>& token_ids, int start_pos, std::vector<float>* out_logits) {
    int L = static_cast<int>(token_ids.size());
    if (L <= 0 || L > max_prefill_ || start_pos + L > max_seq_) return -1;

    EglGuard guard(dpy_, surf_, ctx_);
    if (!guard.ok) return -1;
    glBindVertexArray(vao_);

    // 1. Dequantize token embeddings and upload into t_x_ [L, 64, 4] RGBA16F
    std::vector<float> emb_f32(1024);
    std::vector<uint16_t> emb_f16(size_t(4) * 64 * L * 4);
    for (int t = 0; t < L; t++) {
        model_->embed_token(token_ids[t], emb_f32.data());
        for (int gy = 0; gy < 64; gy++) {
            for (int l = 0; l < 4; l++) {
                size_t dst_off = ((size_t(l) * 64 + gy) * L + t) * 4;
                for (int lane = 0; lane < 4; lane++) {
                    emb_f16[dst_off + lane] = f32_to_f16(emb_f32[gy * 16 + l * 4 + lane]);
                }
            }
        }
    }
    glBindTexture(GL_TEXTURE_2D_ARRAY, t_x_.tex);
    glPixelStorei(GL_UNPACK_ALIGNMENT, 1);
    glTexSubImage3D(GL_TEXTURE_2D_ARRAY, 0, 0, 0, 0, L, 64, 4, GL_RGBA, GL_HALF_FLOAT, emb_f16.data());

    TexFbo* cur_x = &t_x_;
    TexFbo* alt_x = &t_x2_;

    for (int li = 0; li < Qwen35Model::NUM_LAYERS; li++) {
        const auto& G = layers_[li];

        // Input RMSNorm: cur_x -> t_norm_
        draw_rmsnorm(cur_x->tex, t_norm_, L, G.input_norm_row, 0);

        if (!G.is_full_attn) {
            int la = G.la_idx;
            draw_q4(G.in_proj_qkv, t_norm_.tex, 0, t_qkv_, L, false);
            draw_q4(G.in_proj_a,   t_norm_.tex, 0, t_a_,   L, false);
            draw_q4(G.in_proj_b,   t_norm_.tex, 0, t_b_,   L, false);
            draw_q4(G.in_proj_z,   t_norm_.tex, 0, t_z_,   L, false);

            // Conv1D + SiLU
            glUseProgram(p_conv_);
            glBindFramebuffer(GL_FRAMEBUFFER, t_conv_out_.fbo);
            glViewport(0, 0, L, 384);
            glActiveTexture(GL_TEXTURE0); glBindTexture(GL_TEXTURE_2D_ARRAY, t_qkv_.tex);
            glActiveTexture(GL_TEXTURE1); glBindTexture(GL_TEXTURE_2D_ARRAY, conv_state_[la].tex);
            glActiveTexture(GL_TEXTURE2); glBindTexture(GL_TEXTURE_2D_ARRAY, tex_conv_w_);
            glUniform1i(u_conv_qkv_, 0);
            glUniform1i(u_conv_st_,  1);
            glUniform1i(u_conv_w_,   2);
            glUniform1i(u_conv_la_,  la);
            glDrawArrays(GL_TRIANGLES, 0, 3);

            // Update ConvState -> conv_state_tmp_, then swap!
            glUseProgram(p_conv_upd_);
            glBindFramebuffer(GL_FRAMEBUFFER, conv_state_tmp_.fbo);
            glViewport(0, 0, 3, 384);
            glActiveTexture(GL_TEXTURE0); glBindTexture(GL_TEXTURE_2D_ARRAY, t_qkv_.tex);
            glActiveTexture(GL_TEXTURE1); glBindTexture(GL_TEXTURE_2D_ARRAY, conv_state_[la].tex);
            glUniform1i(u_cu_qkv_, 0);
            glUniform1i(u_cu_st_,  1);
            glUniform1i(u_cu_L_,   L);
            glDrawArrays(GL_TRIANGLES, 0, 3);
            std::swap(conv_state_[la], conv_state_tmp_);

            // DeltaNet Recurrence per token t = 0..L-1
            for (int t = 0; t < L; t++) {
                // 4a) L2-norm Q, K
                glUseProgram(p_dn_qk_);
                glBindFramebuffer(GL_FRAMEBUFFER, t_dn_qk_.fbo);
                glViewport(0, 0, 2, 128);
                glActiveTexture(GL_TEXTURE0); glBindTexture(GL_TEXTURE_2D_ARRAY, t_conv_out_.tex);
                glUniform1i(u_dnqk_conv_, 0);
                glUniform1i(u_dnqk_t_, t);
                glDrawArrays(GL_TRIANGLES, 0, 3);

                // 4b) Delta
                glUseProgram(p_dn_delta_);
                glBindFramebuffer(GL_FRAMEBUFFER, t_dn_delta_.fbo);
                glViewport(0, 0, 1, 128);
                glActiveTexture(GL_TEXTURE0); glBindTexture(GL_TEXTURE_2D_ARRAY, rnn_state_[la].tex);
                glActiveTexture(GL_TEXTURE1); glBindTexture(GL_TEXTURE_2D_ARRAY, t_dn_qk_.tex);
                glActiveTexture(GL_TEXTURE2); glBindTexture(GL_TEXTURE_2D_ARRAY, t_conv_out_.tex);
                glActiveTexture(GL_TEXTURE3); glBindTexture(GL_TEXTURE_2D_ARRAY, t_a_.tex);
                glActiveTexture(GL_TEXTURE4); glBindTexture(GL_TEXTURE_2D_ARRAY, t_b_.tex);
                glActiveTexture(GL_TEXTURE5); glBindTexture(GL_TEXTURE_2D, tex_la_params_);
                glUniform1i(u_dnd_S_,    0);
                glUniform1i(u_dnd_qk_,   1);
                glUniform1i(u_dnd_conv_, 2);
                glUniform1i(u_dnd_a_,    3);
                glUniform1i(u_dnd_b_,    4);
                glUniform1i(u_dnd_p_,    5);
                glUniform1i(u_dnd_t_,    t);
                glUniform1i(u_dnd_la_,   la);
                glDrawArrays(GL_TRIANGLES, 0, 3);

                // 4c) Rank-1 S update -> rnn_state_tmp_, then swap!
                glUseProgram(p_dn_upd_s_);
                glBindFramebuffer(GL_FRAMEBUFFER, rnn_state_tmp_.fbo);
                glViewport(0, 0, 128, 128);
                glActiveTexture(GL_TEXTURE0); glBindTexture(GL_TEXTURE_2D_ARRAY, rnn_state_[la].tex);
                glActiveTexture(GL_TEXTURE1); glBindTexture(GL_TEXTURE_2D_ARRAY, t_dn_qk_.tex);
                glActiveTexture(GL_TEXTURE2); glBindTexture(GL_TEXTURE_2D_ARRAY, t_dn_delta_.tex);
                glActiveTexture(GL_TEXTURE3); glBindTexture(GL_TEXTURE_2D_ARRAY, t_a_.tex);
                glActiveTexture(GL_TEXTURE4); glBindTexture(GL_TEXTURE_2D, tex_la_params_);
                glUniform1i(u_dns_S_,     0);
                glUniform1i(u_dns_qk_,    1);
                glUniform1i(u_dns_delta_, 2);
                glUniform1i(u_dns_a_,     3);
                glUniform1i(u_dns_p_,     4);
                glUniform1i(u_dns_t_,     t);
                glUniform1i(u_dns_la_,    la);
                glDrawArrays(GL_TRIANGLES, 0, 3);
                std::swap(rnn_state_[la], rnn_state_tmp_);

                // 4d) o_raw
                glUseProgram(p_dn_out_);
                glBindFramebuffer(GL_FRAMEBUFFER, t_dn_raw_.fbo);
                glViewport(0, 0, 1, 128);
                glActiveTexture(GL_TEXTURE0); glBindTexture(GL_TEXTURE_2D_ARRAY, rnn_state_[la].tex);
                glActiveTexture(GL_TEXTURE1); glBindTexture(GL_TEXTURE_2D_ARRAY, t_dn_qk_.tex);
                glUniform1i(u_dno_S_,  0);
                glUniform1i(u_dno_qk_, 1);
                glDrawArrays(GL_TRIANGLES, 0, 3);

                // 4e) Per-head RMSNorm(128) * SiLU(z) -> column t of t_attn_out_
                glUseProgram(p_dn_normz_);
                glBindFramebuffer(GL_FRAMEBUFFER, t_attn_out_.fbo);
                glViewport(t, 0, 1, 128);
                glActiveTexture(GL_TEXTURE0); glBindTexture(GL_TEXTURE_2D_ARRAY, t_dn_raw_.tex);
                glActiveTexture(GL_TEXTURE1); glBindTexture(GL_TEXTURE_2D_ARRAY, t_z_.tex);
                glActiveTexture(GL_TEXTURE2); glBindTexture(GL_TEXTURE_2D, tex_la_params_);
                glUniform1i(u_dnnz_raw_, 0);
                glUniform1i(u_dnnz_z_,   1);
                glUniform1i(u_dnnz_p_,   2);
                glUniform1i(u_dnnz_t_,   t);
                glUniform1i(u_dnnz_la_,  la);
                glDrawArrays(GL_TRIANGLES, 0, 3);
            }

            // out_proj + residual add -> alt_x, then swap!
            draw_q4(G.out_proj, t_attn_out_.tex, cur_x->tex, *alt_x, L, true);
            std::swap(cur_x, alt_x);
        } else {
            int fa = G.fa_idx;
            draw_q4(G.q_proj, t_norm_.tex, 0, t_qkv_, L, false);
            draw_q4(G.k_proj, t_norm_.tex, 0, t_k_,   L, false);
            draw_q4(G.v_proj, t_norm_.tex, 0, t_v_,   L, false);

            // Q RMSNorm + RoPE -> t_q_
            glUseProgram(p_qk_q_);
            glBindFramebuffer(GL_FRAMEBUFFER, t_q_.fbo);
            glViewport(0, 0, L, 128);
            glActiveTexture(GL_TEXTURE0); glBindTexture(GL_TEXTURE_2D_ARRAY, t_qkv_.tex);
            glActiveTexture(GL_TEXTURE1); glBindTexture(GL_TEXTURE_2D, tex_norms_);
            glActiveTexture(GL_TEXTURE2); glBindTexture(GL_TEXTURE_2D, tex_invfreq_);
            glUniform1i(u_qkq_qkv_,  0);
            glUniform1i(u_qkq_w_,    1);
            glUniform1i(u_qkq_invf_, 2);
            glUniform1i(u_qkq_wrow_, G.q_norm_row);
            glUniform1i(u_qkq_spos_, start_pos);
            glDrawArrays(GL_TRIANGLES, 0, 3);

            // K RMSNorm + RoPE -> k_cache_[fa] at viewport(start_pos, 0, L, 32)
            glUseProgram(p_qk_k_);
            glBindFramebuffer(GL_FRAMEBUFFER, k_cache_[fa].fbo);
            glViewport(start_pos, 0, L, 32);
            glActiveTexture(GL_TEXTURE0); glBindTexture(GL_TEXTURE_2D_ARRAY, t_k_.tex);
            glActiveTexture(GL_TEXTURE1); glBindTexture(GL_TEXTURE_2D, tex_norms_);
            glActiveTexture(GL_TEXTURE2); glBindTexture(GL_TEXTURE_2D, tex_invfreq_);
            glUniform1i(u_qkk_k_,    0);
            glUniform1i(u_qkk_w_,    1);
            glUniform1i(u_qkk_invf_, 2);
            glUniform1i(u_qkk_wrow_, G.k_norm_row);
            glUniform1i(u_qkk_spos_, start_pos);
            glDrawArrays(GL_TRIANGLES, 0, 3);

            // Copy V -> v_cache_[fa] at viewport(start_pos, 0, L, 32)
            glUseProgram(p_copy_);
            glBindFramebuffer(GL_FRAMEBUFFER, v_cache_[fa].fbo);
            glViewport(start_pos, 0, L, 32);
            glActiveTexture(GL_TEXTURE0); glBindTexture(GL_TEXTURE_2D_ARRAY, t_v_.tex);
            glUniform1i(u_cp_in_,   0);
            glUniform1i(u_cp_xoff_, start_pos);
            glDrawArrays(GL_TRIANGLES, 0, 3);

            // Full GQA Attention + Fused * sigmoid(Gate) -> t_attn_out_
            glUseProgram(p_gqa_);
            glBindFramebuffer(GL_FRAMEBUFFER, t_attn_out_.fbo);
            glViewport(0, 0, L, 128);
            glActiveTexture(GL_TEXTURE0); glBindTexture(GL_TEXTURE_2D_ARRAY, t_q_.tex);
            glActiveTexture(GL_TEXTURE1); glBindTexture(GL_TEXTURE_2D_ARRAY, t_qkv_.tex);
            glActiveTexture(GL_TEXTURE2); glBindTexture(GL_TEXTURE_2D_ARRAY, k_cache_[fa].tex);
            glActiveTexture(GL_TEXTURE3); glBindTexture(GL_TEXTURE_2D_ARRAY, v_cache_[fa].tex);
            glUniform1i(u_gqa_q_,    0);
            glUniform1i(u_gqa_qkv_,  1);
            glUniform1i(u_gqa_kc_,   2);
            glUniform1i(u_gqa_vc_,   3);
            glUniform1i(u_gqa_spos_, start_pos);
            glDrawArrays(GL_TRIANGLES, 0, 3);

            // o_proj + residual -> alt_x, then swap!
            draw_q4(G.o_proj, t_attn_out_.tex, cur_x->tex, *alt_x, L, true);
            std::swap(cur_x, alt_x);
        }

        // Post-Attention RMSNorm
        draw_rmsnorm(cur_x->tex, t_norm_, L, G.post_attn_norm_row, 0);

        // SwiGLU MLP
        draw_q4(G.gate_proj, t_norm_.tex, 0, t_mlp_gate_, L, false);
        draw_q4(G.up_proj,   t_norm_.tex, 0, t_mlp_up_,   L, false);

        glUseProgram(p_swiglu_);
        glBindFramebuffer(GL_FRAMEBUFFER, t_mlp_act_.fbo);
        glViewport(0, 0, L, 224);
        glActiveTexture(GL_TEXTURE0); glBindTexture(GL_TEXTURE_2D_ARRAY, t_mlp_gate_.tex);
        glActiveTexture(GL_TEXTURE1); glBindTexture(GL_TEXTURE_2D_ARRAY, t_mlp_up_.tex);
        glUniform1i(u_swi_gate_, 0);
        glUniform1i(u_swi_up_,   1);
        glDrawArrays(GL_TRIANGLES, 0, 3);

        draw_q4(G.down_proj, t_mlp_act_.tex, cur_x->tex, *alt_x, L, true);
        std::swap(cur_x, alt_x);

        // Periodic flush during large prefill to prevent GPU watchdog timeout on Adreno 540
        if (L > 1 && ((li + 1) % 4 == 0)) {
            glFinish();
        }
    }

    // Final RMSNorm on last token (t = L - 1) -> t_norm_[0]
    draw_rmsnorm(cur_x->tex, t_norm_, 1, final_norm_row_, L - 1);

    // lm_head (tiled 32 x 485 x 4 = 248,320 logits!)
    draw_q4(lm_head_, t_norm_.tex, 0, t_logits_, 1, false, 0);

    // GPU Argmax -> [32, 1] RGBA32F (512 bytes readback!)
    glUseProgram(p_argmax_);
    glBindFramebuffer(GL_FRAMEBUFFER, fbo_argmax_);
    glViewport(0, 0, 32, 1);
    glActiveTexture(GL_TEXTURE0); glBindTexture(GL_TEXTURE_2D_ARRAY, t_logits_.tex);
    glUniform1i(u_am_logits_, 0);
    glUniform1i(u_am_H_, 485);
    glDrawArrays(GL_TRIANGLES, 0, 3);

    float cands[32 * 4];
    glReadPixels(0, 0, 32, 1, GL_RGBA, GL_FLOAT, cands);

    if (out_logits) {
        out_logits->resize(Qwen35Model::VOCAB);
        std::vector<float> layer_buf(size_t(32) * 485 * 4);
        glBindFramebuffer(GL_FRAMEBUFFER, fbo_read_);
        for (int l = 0; l < 4; l++) {
            glFramebufferTextureLayer(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, t_logits_.tex, 0, l);
            glReadPixels(0, 0, 32, 485, GL_RGBA, GL_FLOAT, layer_buf.data());
            for (int gy = 0; gy < 485; gy++) {
                for (int tx = 0; tx < 32; tx++) {
                    int base = tx * (485 * 16) + gy * 16 + l * 4;
                    const float* s = layer_buf.data() + (size_t(gy) * 32 + tx) * 4;
                    (*out_logits)[base + 0] = s[0];
                    (*out_logits)[base + 1] = s[1];
                    (*out_logits)[base + 2] = s[2];
                    (*out_logits)[base + 3] = s[3];
                }
            }
        }
    }
    glBindFramebuffer(GL_FRAMEBUFFER, 0);

    float best_v = -1e30f;
    int best_i = 0;
    for (int tx = 0; tx < 32; tx++) {
        if (cands[tx * 4 + 0] > best_v) {
            best_v = cands[tx * 4 + 0];
            best_i = static_cast<int>(std::lround(cands[tx * 4 + 1]));
        }
    }
    return best_i;
}

void Qwen35GlesRuntime::destroy() {
    if (dpy_ != EGL_NO_DISPLAY) {
        if (surf_ != EGL_NO_SURFACE && ctx_ != EGL_NO_CONTEXT) {
            EglGuard guard(dpy_, surf_, ctx_);
            if (guard.ok) {
                for (auto& G : layers_) {
                    destroy_q4(G.in_proj_qkv); destroy_q4(G.in_proj_a); destroy_q4(G.in_proj_b);
                    destroy_q4(G.in_proj_z); destroy_q4(G.out_proj);
                    destroy_q4(G.q_proj); destroy_q4(G.k_proj); destroy_q4(G.v_proj); destroy_q4(G.o_proj);
                    destroy_q4(G.gate_proj); destroy_q4(G.up_proj); destroy_q4(G.down_proj);
                }
                layers_.clear();
                destroy_q4(lm_head_);
                auto dt = [](GLuint& t) { if (t) { glDeleteTextures(1, &t); t = 0; } };
                dt(tex_norms_); dt(tex_conv_w_); dt(tex_la_params_); dt(tex_invfreq_); dt(dummy_arr_); dt(tex_argmax_);
                for (int i = 0; i < 18; i++) { destroy_arr_fbo(conv_state_[i]); destroy_arr_fbo(rnn_state_[i]); }
                destroy_arr_fbo(conv_state_tmp_); destroy_arr_fbo(rnn_state_tmp_);
                for (int i = 0; i < 6; i++) { destroy_arr_fbo(k_cache_[i]); destroy_arr_fbo(v_cache_[i]); }
                destroy_arr_fbo(t_x_); destroy_arr_fbo(t_x2_); destroy_arr_fbo(t_norm_);
                destroy_arr_fbo(t_qkv_); destroy_arr_fbo(t_conv_out_); destroy_arr_fbo(t_a_); destroy_arr_fbo(t_b_);
                destroy_arr_fbo(t_z_); destroy_arr_fbo(t_dn_qk_); destroy_arr_fbo(t_dn_delta_); destroy_arr_fbo(t_dn_raw_);
                destroy_arr_fbo(t_q_); destroy_arr_fbo(t_k_); destroy_arr_fbo(t_v_); destroy_arr_fbo(t_attn_out_);
                destroy_arr_fbo(t_mlp_gate_); destroy_arr_fbo(t_mlp_up_); destroy_arr_fbo(t_mlp_act_);
                destroy_arr_fbo(t_splitk_); destroy_arr_fbo(t_logits_);
                auto df = [](GLuint& f) { if (f) { glDeleteFramebuffers(1, &f); f = 0; } };
                df(fbo_argmax_); df(fbo_read_);
                if (vao_) { glDeleteVertexArrays(1, &vao_); vao_ = 0; }
                auto dp = [](GLuint& p) { if (p) { glDeleteProgram(p); p = 0; } };
                dp(p_q4_); dp(p_reduce_k_); dp(p_rms_); dp(p_conv_); dp(p_conv_upd_); dp(p_dn_qk_); dp(p_dn_delta_);
                dp(p_dn_upd_s_); dp(p_dn_out_); dp(p_dn_normz_); dp(p_qk_q_); dp(p_qk_k_);
                dp(p_copy_); dp(p_gqa_); dp(p_swiglu_); dp(p_argmax_);
            }
        }
        if (ctx_ != EGL_NO_CONTEXT) { eglDestroyContext(dpy_, ctx_); ctx_ = EGL_NO_CONTEXT; }
        if (surf_ != EGL_NO_SURFACE) { eglDestroySurface(dpy_, surf_); surf_ = EGL_NO_SURFACE; }
        eglTerminate(dpy_);
        dpy_ = EGL_NO_DISPLAY;
    }
}

#else

Qwen35GlesRuntime::~Qwen35GlesRuntime() {}
bool Qwen35GlesRuntime::init(const Qwen35Model&, int, int) { return false; }
void Qwen35GlesRuntime::destroy() {}
void Qwen35GlesRuntime::reset_state() {}
int Qwen35GlesRuntime::forward(const std::vector<int>&, int, std::vector<float>*) { return -1; }

#endif
