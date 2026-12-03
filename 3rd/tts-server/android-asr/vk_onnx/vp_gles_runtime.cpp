#include "vp_gles_runtime.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstring>

#if defined(__ANDROID__) || defined(ENABLE_GLES)

namespace {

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

const char* VP_VS = R"(#version 300 es
void main() {
    vec2 p = vec2((gl_VertexID == 1) ? 3.0 : -1.0, (gl_VertexID == 2) ? 3.0 : -1.0);
    gl_Position = vec4(p, 0.0, 1.0);
}
)";

// Folded 4-layer TEXTURE_2D_ARRAY layout:
//   Tensor [C, H, W] (C % 16 == 0, C4 = C/4, G = C4/4 = C/16) is stored as:
//     TEXTURE_2D_ARRAY(width = W, height = H * G, depth = 4)
//   Channel vec4 index c4 = g*4 + l lives at ivec3(w, g * H + h, l).
//   Every Conv2D layer executes in a SINGLE MRT4 draw call (writing 4 layers = 16 output channels per fragment)!

const char* VP_CONV1X1_MRT4_FP16_FS = R"(#version 300 es
precision mediump float;
precision highp int;
precision mediump sampler2D;
precision mediump sampler2DArray;

uniform sampler2DArray uInA;
uniform sampler2DArray uInB;
uniform sampler2DArray uRes;
uniform sampler2D uW;
uniform highp sampler2D uBias;
uniform int uHin;
uniform int uHout;
uniform int uInAC4;
uniform int uInBC4;
uniform int uStride;
uniform int uAct;      // 0=none, 1=relu, 2=clip20, 3=silu, 4=aff_blend
uniform int uAddRes;
uniform int uInAOff;   // in c4 units (always multiple of 4)
uniform int uInBOff;   // in c4 units (always multiple of 4)

layout(location = 0) out vec4 out0;
layout(location = 1) out vec4 out1;
layout(location = 2) out vec4 out2;
layout(location = 3) out vec4 out3;

highp vec4 safe_tanh(highp vec4 v) {
    highp vec4 e = exp(-2.0 * abs(clamp(v, vec4(-12.0), vec4(12.0))));
    highp vec4 t = (vec4(1.0) - e) / (vec4(1.0) + e);
    return mix(-t, t, greaterThanEqual(v, vec4(0.0)));
}

highp vec4 act_fn(highp vec4 v) {
    if (uAct == 1) return max(v, vec4(0.0));
    if (uAct == 2) return clamp(v, vec4(0.0), vec4(20.0));
    if (uAct == 3) return v / (vec4(1.0) + exp(clamp(-v, vec4(-15.0), vec4(15.0))));
    return v;
}

void main() {
    int ow = int(gl_FragCoord.x);
    int y  = int(gl_FragCoord.y);
    int g  = y / uHout;
    int oh = y - g * uHout;
    int oc4Base = g * 4;
    int iw = ow * uStride;
    int ih = oh * uStride;

    vec4 acc0 = texelFetch(uBias, ivec2(oc4Base + 0, 0), 0);
    vec4 acc1 = texelFetch(uBias, ivec2(oc4Base + 1, 0), 0);
    vec4 acc2 = texelFetch(uBias, ivec2(oc4Base + 2, 0), 0);
    vec4 acc3 = texelFetch(uBias, ivec2(oc4Base + 3, 0), 0);

    for (int ic = 0; ic < uInAC4; ic++) {
        int c4 = uInAOff + ic;
        vec4 x = texelFetch(uInA, ivec3(iw, (c4 >> 2) * uHin + ih, c4 & 3), 0);
        int c0 = ic * 4;
        acc0 += x.x * texelFetch(uW, ivec2(c0 + 0, oc4Base + 0), 0)
              + x.y * texelFetch(uW, ivec2(c0 + 1, oc4Base + 0), 0)
              + x.z * texelFetch(uW, ivec2(c0 + 2, oc4Base + 0), 0)
              + x.w * texelFetch(uW, ivec2(c0 + 3, oc4Base + 0), 0);
        acc1 += x.x * texelFetch(uW, ivec2(c0 + 0, oc4Base + 1), 0)
              + x.y * texelFetch(uW, ivec2(c0 + 1, oc4Base + 1), 0)
              + x.z * texelFetch(uW, ivec2(c0 + 2, oc4Base + 1), 0)
              + x.w * texelFetch(uW, ivec2(c0 + 3, oc4Base + 1), 0);
        acc2 += x.x * texelFetch(uW, ivec2(c0 + 0, oc4Base + 2), 0)
              + x.y * texelFetch(uW, ivec2(c0 + 1, oc4Base + 2), 0)
              + x.z * texelFetch(uW, ivec2(c0 + 2, oc4Base + 2), 0)
              + x.w * texelFetch(uW, ivec2(c0 + 3, oc4Base + 2), 0);
        acc3 += x.x * texelFetch(uW, ivec2(c0 + 0, oc4Base + 3), 0)
              + x.y * texelFetch(uW, ivec2(c0 + 1, oc4Base + 3), 0)
              + x.z * texelFetch(uW, ivec2(c0 + 2, oc4Base + 3), 0)
              + x.w * texelFetch(uW, ivec2(c0 + 3, oc4Base + 3), 0);
    }

    if (uInBC4 > 0) {
        int colBase = uInAC4 * 4;
        for (int ic = 0; ic < uInBC4; ic++) {
            int c4 = uInBOff + ic;
            vec4 x = texelFetch(uInB, ivec3(iw, (c4 >> 2) * uHin + ih, c4 & 3), 0);
            int c0 = colBase + ic * 4;
            acc0 += x.x * texelFetch(uW, ivec2(c0 + 0, oc4Base + 0), 0)
                  + x.y * texelFetch(uW, ivec2(c0 + 1, oc4Base + 0), 0)
                  + x.z * texelFetch(uW, ivec2(c0 + 2, oc4Base + 0), 0)
                  + x.w * texelFetch(uW, ivec2(c0 + 3, oc4Base + 0), 0);
            acc1 += x.x * texelFetch(uW, ivec2(c0 + 0, oc4Base + 1), 0)
                  + x.y * texelFetch(uW, ivec2(c0 + 1, oc4Base + 1), 0)
                  + x.z * texelFetch(uW, ivec2(c0 + 2, oc4Base + 1), 0)
                  + x.w * texelFetch(uW, ivec2(c0 + 3, oc4Base + 1), 0);
            acc2 += x.x * texelFetch(uW, ivec2(c0 + 0, oc4Base + 2), 0)
                  + x.y * texelFetch(uW, ivec2(c0 + 1, oc4Base + 2), 0)
                  + x.z * texelFetch(uW, ivec2(c0 + 2, oc4Base + 2), 0)
                  + x.w * texelFetch(uW, ivec2(c0 + 3, oc4Base + 2), 0);
            acc3 += x.x * texelFetch(uW, ivec2(c0 + 0, oc4Base + 3), 0)
                  + x.y * texelFetch(uW, ivec2(c0 + 1, oc4Base + 3), 0)
                  + x.z * texelFetch(uW, ivec2(c0 + 2, oc4Base + 3), 0)
                  + x.w * texelFetch(uW, ivec2(c0 + 3, oc4Base + 3), 0);
        }
    }

    if (uAct == 4) {
        highp vec4 ha0 = acc0, ha1 = acc1, ha2 = acc2, ha3 = acc3;
        highp vec4 w0 = vec4(1.0) + safe_tanh(ha0);
        highp vec4 w1 = vec4(1.0) + safe_tanh(ha1);
        highp vec4 w2 = vec4(1.0) + safe_tanh(ha2);
        highp vec4 w3 = vec4(1.0) + safe_tanh(ha3);
        int bg = (uInBOff >> 2) + g;
        int by = bg * uHout + oh;
        highp vec4 a0 = texelFetch(uInB, ivec3(ow, y, 0), 0);
        highp vec4 a1 = texelFetch(uInB, ivec3(ow, y, 1), 0);
        highp vec4 a2 = texelFetch(uInB, ivec3(ow, y, 2), 0);
        highp vec4 a3 = texelFetch(uInB, ivec3(ow, y, 3), 0);
        highp vec4 b0 = texelFetch(uRes, ivec3(ow, by, 0), 0);
        highp vec4 b1 = texelFetch(uRes, ivec3(ow, by, 1), 0);
        highp vec4 b2 = texelFetch(uRes, ivec3(ow, by, 2), 0);
        highp vec4 b3 = texelFetch(uRes, ivec3(ow, by, 3), 0);
        out0 = a0 * w0 + b0 * (vec4(2.0) - w0);
        out1 = a1 * w1 + b1 * (vec4(2.0) - w1);
        out2 = a2 * w2 + b2 * (vec4(2.0) - w2);
        out3 = a3 * w3 + b3 * (vec4(2.0) - w3);
        return;
    }

    highp vec4 h0 = acc0, h1 = acc1, h2 = acc2, h3 = acc3;
    if (uAddRes != 0) {
        highp vec4 r0 = texelFetch(uRes, ivec3(ow, y, 0), 0);
        highp vec4 r1 = texelFetch(uRes, ivec3(ow, y, 1), 0);
        highp vec4 r2 = texelFetch(uRes, ivec3(ow, y, 2), 0);
        highp vec4 r3 = texelFetch(uRes, ivec3(ow, y, 3), 0);
        h0 += r0; h1 += r1; h2 += r2; h3 += r3;
    }

    out0 = act_fn(h0);
    out1 = act_fn(h1);
    out2 = act_fn(h2);
    out3 = act_fn(h3);
}
)";

const char* VP_CONV1X1_MRT4_FP32_FS = R"(#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler2DArray;

uniform sampler2DArray uInA;
uniform sampler2DArray uInB;
uniform sampler2DArray uRes;
uniform sampler2D uW;
uniform sampler2D uBias;
uniform int uHin;
uniform int uHout;
uniform int uInAC4;
uniform int uInBC4;
uniform int uStride;
uniform int uAct;
uniform int uAddRes;
uniform int uInAOff;
uniform int uInBOff;

layout(location = 0) out vec4 out0;
layout(location = 1) out vec4 out1;
layout(location = 2) out vec4 out2;
layout(location = 3) out vec4 out3;

vec4 safe_tanh(vec4 v) {
    vec4 e = exp(-2.0 * abs(clamp(v, vec4(-12.0), vec4(12.0))));
    vec4 t = (vec4(1.0) - e) / (vec4(1.0) + e);
    return mix(-t, t, greaterThanEqual(v, vec4(0.0)));
}

vec4 act_fn(vec4 v) {
    if (uAct == 1) return max(v, vec4(0.0));
    if (uAct == 2) return clamp(v, vec4(0.0), vec4(20.0));
    if (uAct == 3) return v / (vec4(1.0) + exp(clamp(-v, vec4(-15.0), vec4(15.0))));
    return v;
}

void main() {
    int ow = int(gl_FragCoord.x);
    int y  = int(gl_FragCoord.y);
    int g  = y / uHout;
    int oh = y - g * uHout;
    int oc4Base = g * 4;
    int iw = ow * uStride;
    int ih = oh * uStride;

    vec4 acc0 = texelFetch(uBias, ivec2(oc4Base + 0, 0), 0);
    vec4 acc1 = texelFetch(uBias, ivec2(oc4Base + 1, 0), 0);
    vec4 acc2 = texelFetch(uBias, ivec2(oc4Base + 2, 0), 0);
    vec4 acc3 = texelFetch(uBias, ivec2(oc4Base + 3, 0), 0);

    for (int ic = 0; ic < uInAC4; ic++) {
        int c4 = uInAOff + ic;
        vec4 x = texelFetch(uInA, ivec3(iw, (c4 >> 2) * uHin + ih, c4 & 3), 0);
        int c0 = ic * 4;
        acc0 += x.x * texelFetch(uW, ivec2(c0 + 0, oc4Base + 0), 0)
              + x.y * texelFetch(uW, ivec2(c0 + 1, oc4Base + 0), 0)
              + x.z * texelFetch(uW, ivec2(c0 + 2, oc4Base + 0), 0)
              + x.w * texelFetch(uW, ivec2(c0 + 3, oc4Base + 0), 0);
        acc1 += x.x * texelFetch(uW, ivec2(c0 + 0, oc4Base + 1), 0)
              + x.y * texelFetch(uW, ivec2(c0 + 1, oc4Base + 1), 0)
              + x.z * texelFetch(uW, ivec2(c0 + 2, oc4Base + 1), 0)
              + x.w * texelFetch(uW, ivec2(c0 + 3, oc4Base + 1), 0);
        acc2 += x.x * texelFetch(uW, ivec2(c0 + 0, oc4Base + 2), 0)
              + x.y * texelFetch(uW, ivec2(c0 + 1, oc4Base + 2), 0)
              + x.z * texelFetch(uW, ivec2(c0 + 2, oc4Base + 2), 0)
              + x.w * texelFetch(uW, ivec2(c0 + 3, oc4Base + 2), 0);
        acc3 += x.x * texelFetch(uW, ivec2(c0 + 0, oc4Base + 3), 0)
              + x.y * texelFetch(uW, ivec2(c0 + 1, oc4Base + 3), 0)
              + x.z * texelFetch(uW, ivec2(c0 + 2, oc4Base + 3), 0)
              + x.w * texelFetch(uW, ivec2(c0 + 3, oc4Base + 3), 0);
    }

    if (uInBC4 > 0) {
        int colBase = uInAC4 * 4;
        for (int ic = 0; ic < uInBC4; ic++) {
            int c4 = uInBOff + ic;
            vec4 x = texelFetch(uInB, ivec3(iw, (c4 >> 2) * uHin + ih, c4 & 3), 0);
            int c0 = colBase + ic * 4;
            acc0 += x.x * texelFetch(uW, ivec2(c0 + 0, oc4Base + 0), 0)
                  + x.y * texelFetch(uW, ivec2(c0 + 1, oc4Base + 0), 0)
                  + x.z * texelFetch(uW, ivec2(c0 + 2, oc4Base + 0), 0)
                  + x.w * texelFetch(uW, ivec2(c0 + 3, oc4Base + 0), 0);
            acc1 += x.x * texelFetch(uW, ivec2(c0 + 0, oc4Base + 1), 0)
                  + x.y * texelFetch(uW, ivec2(c0 + 1, oc4Base + 1), 0)
                  + x.z * texelFetch(uW, ivec2(c0 + 2, oc4Base + 1), 0)
                  + x.w * texelFetch(uW, ivec2(c0 + 3, oc4Base + 1), 0);
            acc2 += x.x * texelFetch(uW, ivec2(c0 + 0, oc4Base + 2), 0)
                  + x.y * texelFetch(uW, ivec2(c0 + 1, oc4Base + 2), 0)
                  + x.z * texelFetch(uW, ivec2(c0 + 2, oc4Base + 2), 0)
                  + x.w * texelFetch(uW, ivec2(c0 + 3, oc4Base + 2), 0);
            acc3 += x.x * texelFetch(uW, ivec2(c0 + 0, oc4Base + 3), 0)
                  + x.y * texelFetch(uW, ivec2(c0 + 1, oc4Base + 3), 0)
                  + x.z * texelFetch(uW, ivec2(c0 + 2, oc4Base + 3), 0)
                  + x.w * texelFetch(uW, ivec2(c0 + 3, oc4Base + 3), 0);
        }
    }

    if (uAct == 4) {
        vec4 w0 = vec4(1.0) + safe_tanh(acc0);
        vec4 w1 = vec4(1.0) + safe_tanh(acc1);
        vec4 w2 = vec4(1.0) + safe_tanh(acc2);
        vec4 w3 = vec4(1.0) + safe_tanh(acc3);
        int bg = (uInBOff >> 2) + g;
        int by = bg * uHout + oh;
        out0 = texelFetch(uInB, ivec3(ow, y, 0), 0) * w0 + texelFetch(uRes, ivec3(ow, by, 0), 0) * (vec4(2.0) - w0);
        out1 = texelFetch(uInB, ivec3(ow, y, 1), 0) * w1 + texelFetch(uRes, ivec3(ow, by, 1), 0) * (vec4(2.0) - w1);
        out2 = texelFetch(uInB, ivec3(ow, y, 2), 0) * w2 + texelFetch(uRes, ivec3(ow, by, 2), 0) * (vec4(2.0) - w2);
        out3 = texelFetch(uInB, ivec3(ow, y, 3), 0) * w3 + texelFetch(uRes, ivec3(ow, by, 3), 0) * (vec4(2.0) - w3);
        return;
    }

    if (uAddRes != 0) {
        acc0 += texelFetch(uRes, ivec3(ow, y, 0), 0);
        acc1 += texelFetch(uRes, ivec3(ow, y, 1), 0);
        acc2 += texelFetch(uRes, ivec3(ow, y, 2), 0);
        acc3 += texelFetch(uRes, ivec3(ow, y, 3), 0);
    }

    out0 = act_fn(acc0);
    out1 = act_fn(acc1);
    out2 = act_fn(acc2);
    out3 = act_fn(acc3);
}
)";

const char* VP_CONV3X3_MRT4_FP16_FS = R"(#version 300 es
precision mediump float;
precision highp int;
precision mediump sampler2D;
precision mediump sampler2DArray;

uniform sampler2DArray uInA;
uniform sampler2DArray uInB;
uniform sampler2D uW;
uniform highp sampler2D uBias;
uniform int uHin;
uniform int uWin;
uniform int uHout;
uniform int uInC4;
uniform int uStride;
uniform int uAct;
uniform int uAddInB;
uniform int uInAOff;
uniform int uInBOff;

layout(location = 0) out vec4 out0;
layout(location = 1) out vec4 out1;
layout(location = 2) out vec4 out2;
layout(location = 3) out vec4 out3;

vec4 act_fn(vec4 v) {
    if (uAct == 1) return max(v, vec4(0.0));
    if (uAct == 2) return clamp(v, vec4(0.0), vec4(20.0));
    return v;
}

void main() {
    int ow = int(gl_FragCoord.x);
    int y  = int(gl_FragCoord.y);
    int g  = y / uHout;
    int oh = y - g * uHout;
    int oc4Base = g * 4;

    vec4 acc0 = texelFetch(uBias, ivec2(oc4Base + 0, 0), 0);
    vec4 acc1 = texelFetch(uBias, ivec2(oc4Base + 1, 0), 0);
    vec4 acc2 = texelFetch(uBias, ivec2(oc4Base + 2, 0), 0);
    vec4 acc3 = texelFetch(uBias, ivec2(oc4Base + 3, 0), 0);

    int kStride = uInC4 * 4;
    for (int ky = 0; ky < 3; ky++) {
        int ih = oh * uStride + ky - 1;
        if (ih < 0 || ih >= uHin) continue;
        for (int kx = 0; kx < 3; kx++) {
            int iw = ow * uStride + kx - 1;
            if (iw < 0 || iw >= uWin) continue;
            int kBase = (ky * 3 + kx) * kStride;
            for (int ic = 0; ic < uInC4; ic++) {
                int ca = uInAOff + ic;
                vec4 x = texelFetch(uInA, ivec3(iw, (ca >> 2) * uHin + ih, ca & 3), 0);
                if (uAddInB != 0) {
                    int cb = uInBOff + ic;
                    x += texelFetch(uInB, ivec3(iw, (cb >> 2) * uHin + ih, cb & 3), 0);
                }
                int c0 = kBase + ic * 4;
                acc0 += x.x * texelFetch(uW, ivec2(c0 + 0, oc4Base + 0), 0)
                      + x.y * texelFetch(uW, ivec2(c0 + 1, oc4Base + 0), 0)
                      + x.z * texelFetch(uW, ivec2(c0 + 2, oc4Base + 0), 0)
                      + x.w * texelFetch(uW, ivec2(c0 + 3, oc4Base + 0), 0);
                acc1 += x.x * texelFetch(uW, ivec2(c0 + 0, oc4Base + 1), 0)
                      + x.y * texelFetch(uW, ivec2(c0 + 1, oc4Base + 1), 0)
                      + x.z * texelFetch(uW, ivec2(c0 + 2, oc4Base + 1), 0)
                      + x.w * texelFetch(uW, ivec2(c0 + 3, oc4Base + 1), 0);
                acc2 += x.x * texelFetch(uW, ivec2(c0 + 0, oc4Base + 2), 0)
                      + x.y * texelFetch(uW, ivec2(c0 + 1, oc4Base + 2), 0)
                      + x.z * texelFetch(uW, ivec2(c0 + 2, oc4Base + 2), 0)
                      + x.w * texelFetch(uW, ivec2(c0 + 3, oc4Base + 2), 0);
                acc3 += x.x * texelFetch(uW, ivec2(c0 + 0, oc4Base + 3), 0)
                      + x.y * texelFetch(uW, ivec2(c0 + 1, oc4Base + 3), 0)
                      + x.z * texelFetch(uW, ivec2(c0 + 2, oc4Base + 3), 0)
                      + x.w * texelFetch(uW, ivec2(c0 + 3, oc4Base + 3), 0);
            }
        }
    }

    out0 = act_fn(acc0);
    out1 = act_fn(acc1);
    out2 = act_fn(acc2);
    out3 = act_fn(acc3);
}
)";

const char* VP_CONV3X3_MRT4_FP32_FS = R"(#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler2DArray;

uniform sampler2DArray uInA;
uniform sampler2DArray uInB;
uniform sampler2D uW;
uniform sampler2D uBias;
uniform int uHin;
uniform int uWin;
uniform int uHout;
uniform int uInC4;
uniform int uStride;
uniform int uAct;
uniform int uAddInB;
uniform int uInAOff;
uniform int uInBOff;

layout(location = 0) out vec4 out0;
layout(location = 1) out vec4 out1;
layout(location = 2) out vec4 out2;
layout(location = 3) out vec4 out3;

vec4 act_fn(vec4 v) {
    if (uAct == 1) return max(v, vec4(0.0));
    if (uAct == 2) return clamp(v, vec4(0.0), vec4(20.0));
    return v;
}

void main() {
    int ow = int(gl_FragCoord.x);
    int y  = int(gl_FragCoord.y);
    int g  = y / uHout;
    int oh = y - g * uHout;
    int oc4Base = g * 4;

    vec4 acc0 = texelFetch(uBias, ivec2(oc4Base + 0, 0), 0);
    vec4 acc1 = texelFetch(uBias, ivec2(oc4Base + 1, 0), 0);
    vec4 acc2 = texelFetch(uBias, ivec2(oc4Base + 2, 0), 0);
    vec4 acc3 = texelFetch(uBias, ivec2(oc4Base + 3, 0), 0);

    int kStride = uInC4 * 4;
    for (int ky = 0; ky < 3; ky++) {
        int ih = oh * uStride + ky - 1;
        if (ih < 0 || ih >= uHin) continue;
        for (int kx = 0; kx < 3; kx++) {
            int iw = ow * uStride + kx - 1;
            if (iw < 0 || iw >= uWin) continue;
            int kBase = (ky * 3 + kx) * kStride;
            for (int ic = 0; ic < uInC4; ic++) {
                int ca = uInAOff + ic;
                vec4 x = texelFetch(uInA, ivec3(iw, (ca >> 2) * uHin + ih, ca & 3), 0);
                if (uAddInB != 0) {
                    int cb = uInBOff + ic;
                    x += texelFetch(uInB, ivec3(iw, (cb >> 2) * uHin + ih, cb & 3), 0);
                }
                int c0 = kBase + ic * 4;
                acc0 += x.x * texelFetch(uW, ivec2(c0 + 0, oc4Base + 0), 0)
                      + x.y * texelFetch(uW, ivec2(c0 + 1, oc4Base + 0), 0)
                      + x.z * texelFetch(uW, ivec2(c0 + 2, oc4Base + 0), 0)
                      + x.w * texelFetch(uW, ivec2(c0 + 3, oc4Base + 0), 0);
                acc1 += x.x * texelFetch(uW, ivec2(c0 + 0, oc4Base + 1), 0)
                      + x.y * texelFetch(uW, ivec2(c0 + 1, oc4Base + 1), 0)
                      + x.z * texelFetch(uW, ivec2(c0 + 2, oc4Base + 1), 0)
                      + x.w * texelFetch(uW, ivec2(c0 + 3, oc4Base + 1), 0);
                acc2 += x.x * texelFetch(uW, ivec2(c0 + 0, oc4Base + 2), 0)
                      + x.y * texelFetch(uW, ivec2(c0 + 1, oc4Base + 2), 0)
                      + x.z * texelFetch(uW, ivec2(c0 + 2, oc4Base + 2), 0)
                      + x.w * texelFetch(uW, ivec2(c0 + 3, oc4Base + 2), 0);
                acc3 += x.x * texelFetch(uW, ivec2(c0 + 0, oc4Base + 3), 0)
                      + x.y * texelFetch(uW, ivec2(c0 + 1, oc4Base + 3), 0)
                      + x.z * texelFetch(uW, ivec2(c0 + 2, oc4Base + 3), 0)
                      + x.w * texelFetch(uW, ivec2(c0 + 3, oc4Base + 3), 0);
            }
        }
    }

    out0 = act_fn(acc0);
    out1 = act_fn(acc1);
    out2 = act_fn(acc2);
    out3 = act_fn(acc3);
}
)";

const char* VP_STATS_POOL_FS = R"(#version 300 es
precision highp float;
precision highp int;
precision highp sampler2DArray;

uniform sampler2DArray uIn; // (W4, 10 * 32, 4)
uniform int uW;
out vec4 outColor;

void main() {
    int h = int(gl_FragCoord.x);     // 0..9
    int y = int(gl_FragCoord.y);     // 0..127 = mean, 128..255 = std
    int isStd = y >> 7;
    int c4 = y & 127;
    int iy = (c4 >> 2) * 10 + h;
    int il = c4 & 3;

    vec4 sum = vec4(0.0);
    for (int w = 0; w < uW; w++) {
        sum += texelFetch(uIn, ivec3(w, iy, il), 0);
    }
    vec4 mean = sum / float(uW);
    if (isStd == 0) {
        outColor = mean;
        return;
    }
    vec4 vsum = vec4(0.0);
    for (int w = 0; w < uW; w++) {
        vec4 d = texelFetch(uIn, ivec3(w, iy, il), 0) - mean;
        vsum += d * d;
    }
    float denom = max(float(uW - 1), 1.0);
    outColor = sqrt(vsum / denom + vec4(1e-8));
}
)";

} // namespace

VpGlesRuntime::~VpGlesRuntime() { destroy(); }

bool VpGlesRuntime::compile(const char* vs_src, const char* fs_src, GLuint& out_p) {
    auto comp = [](GLenum type, const char* src) -> GLuint {
        GLuint s = glCreateShader(type);
        glShaderSource(s, 1, &src, nullptr);
        glCompileShader(s);
        GLint ok = 0;
        glGetShaderiv(s, GL_COMPILE_STATUS, &ok);
        if (!ok) {
            char log[1024];
            glGetShaderInfoLog(s, sizeof(log), nullptr, log);
            fprintf(stderr, "VpGles shader err: %s\n", log);
            glDeleteShader(s);
            return 0;
        }
        return s;
    };
    GLuint vs = comp(GL_VERTEX_SHADER, vs_src);
    GLuint fs = comp(GL_FRAGMENT_SHADER, fs_src);
    if (!vs || !fs) { if (vs) glDeleteShader(vs); if (fs) glDeleteShader(fs); return false; }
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
        fprintf(stderr, "VpGles link err: %s\n", log);
        glDeleteProgram(p);
        return false;
    }
    out_p = p;
    return true;
}

bool VpGlesRuntime::probe_fp16_mrt4() {
    GLuint t = mk_tex_arr(2, 2, 4, GL_RGBA16F, GL_RGBA, GL_HALF_FLOAT);
    glBindFramebuffer(GL_FRAMEBUFFER, fbo_mrt4_);
    for (int i = 0; i < 4; i++) {
        glFramebufferTextureLayer(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0 + i, t, 0, i);
    }
    GLenum bufs[4] = {GL_COLOR_ATTACHMENT0, GL_COLOR_ATTACHMENT1, GL_COLOR_ATTACHMENT2, GL_COLOR_ATTACHMENT3};
    glDrawBuffers(4, bufs);
    GLenum st = glCheckFramebufferStatus(GL_FRAMEBUFFER);
    for (int i = 0; i < 4; i++) {
        glFramebufferTextureLayer(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0 + i, 0, 0, 0);
    }
    glDeleteTextures(1, &t);
    return st == GL_FRAMEBUFFER_COMPLETE;
}

GLuint VpGlesRuntime::mk_tex2d(int w, int h, GLenum int_fmt, GLenum fmt, GLenum type, const void* data) {
    GLuint t = 0;
    glGenTextures(1, &t);
    glBindTexture(GL_TEXTURE_2D, t);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
    glPixelStorei(GL_UNPACK_ALIGNMENT, 1);
    glTexImage2D(GL_TEXTURE_2D, 0, static_cast<GLint>(int_fmt), w, h, 0, fmt, type, data);
    return t;
}

GLuint VpGlesRuntime::mk_tex_arr(int w, int h, int d, GLenum int_fmt, GLenum fmt, GLenum type) {
    GLuint t = 0;
    glGenTextures(1, &t);
    glBindTexture(GL_TEXTURE_2D_ARRAY, t);
    glTexParameteri(GL_TEXTURE_2D_ARRAY, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D_ARRAY, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D_ARRAY, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D_ARRAY, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
    glTexImage3D(GL_TEXTURE_2D_ARRAY, 0, static_cast<GLint>(int_fmt), w, h, d, 0, fmt, type, nullptr);
    return t;
}

VpGlesRuntime::TexFbo VpGlesRuntime::mk_rt_arr(int w, int h, GLenum int_fmt, GLenum fmt, GLenum type) {
    TexFbo rt;
    rt.tex = mk_tex_arr(w, h, 4, int_fmt, fmt, type);
    glGenFramebuffers(1, &rt.fbo);
    glBindFramebuffer(GL_FRAMEBUFFER, rt.fbo);
    for (int i = 0; i < 4; i++) {
        glFramebufferTextureLayer(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0 + i, rt.tex, 0, i);
    }
    const GLenum bufs[4] = {GL_COLOR_ATTACHMENT0, GL_COLOR_ATTACHMENT1, GL_COLOR_ATTACHMENT2, GL_COLOR_ATTACHMENT3};
    glDrawBuffers(4, bufs);
    return rt;
}

VpGlesRuntime::GlConv VpGlesRuntime::upload_conv(const VpConvLayer& src) {
    GlConv g;
    g.C_out = src.C_out;
    g.C_in = src.C_in;
    g.kH = src.kH;
    g.kW = src.kW;
    g.stride = src.stride;

    int oc4 = (src.C_out + 3) / 4;
    int ic4 = (src.C_in + 3) / 4;
    int ksz = src.kH * src.kW;
    int tex_w = ksz * ic4 * 4;
    int tex_h = oc4;

    if (use_fp16_) {
        std::vector<uint16_t> buf(size_t(tex_w) * tex_h * 4, 0);
        for (int o = 0; o < oc4; o++) {
            for (int k = 0; k < ksz; k++) {
                for (int i = 0; i < ic4; i++) {
                    for (int ii = 0; ii < 4; ii++) {
                        int cin = i * 4 + ii;
                        if (cin >= src.C_in) continue;
                        int col = (k * ic4 + i) * 4 + ii;
                        uint16_t* dst = buf.data() + (size_t(o) * tex_w + col) * 4;
                        for (int oo = 0; oo < 4; oo++) {
                            int cout = o * 4 + oo;
                            if (cout < src.C_out) {
                                dst[oo] = vp_float_to_half(src.w[size_t(cout) * src.C_in * ksz + size_t(cin) * ksz + k]);
                            }
                        }
                    }
                }
            }
        }
        g.w_tex = mk_tex2d(tex_w, tex_h, GL_RGBA16F, GL_RGBA, GL_HALF_FLOAT, buf.data());
    } else {
        std::vector<float> buf(size_t(tex_w) * tex_h * 4, 0.0f);
        for (int o = 0; o < oc4; o++) {
            for (int k = 0; k < ksz; k++) {
                for (int i = 0; i < ic4; i++) {
                    for (int ii = 0; ii < 4; ii++) {
                        int cin = i * 4 + ii;
                        if (cin >= src.C_in) continue;
                        int col = (k * ic4 + i) * 4 + ii;
                        float* dst = buf.data() + (size_t(o) * tex_w + col) * 4;
                        for (int oo = 0; oo < 4; oo++) {
                            int cout = o * 4 + oo;
                            if (cout < src.C_out) {
                                dst[oo] = src.w[size_t(cout) * src.C_in * ksz + size_t(cin) * ksz + k];
                            }
                        }
                    }
                }
            }
        }
        g.w_tex = mk_tex2d(tex_w, tex_h, GL_RGBA32F, GL_RGBA, GL_FLOAT, buf.data());
    }
    model_texs_.push_back(g.w_tex);

    std::vector<float> bbuf(size_t(oc4) * 4, 0.0f);
    for (int o = 0; o < src.C_out; o++) bbuf[static_cast<size_t>(o)] = src.b[static_cast<size_t>(o)];
    g.b_tex = mk_tex2d(oc4, 1, GL_RGBA32F, GL_RGBA, GL_FLOAT, bbuf.data());
    model_texs_.push_back(g.b_tex);
    return g;
}

bool VpGlesRuntime::init(const Eres2NetModel& model, int initial_max_T, bool allow_fp16) {
    seg1_host_.emb_dim = model.emb_dim;
    seg1_host_.pool_dim = model.pool_dim;
    seg1_host_.seg1_w = model.seg1_w;
    seg1_host_.seg1_b = model.seg1_b;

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
        renderer_ = (r && *r) ? std::string(r) : "OpenGL ES";
        glGenFramebuffers(1, &fbo_);
        glGenFramebuffers(1, &fbo_mrt4_);
        glGenVertexArrays(1, &vao_);
        glBindVertexArray(vao_);

        use_fp16_ = allow_fp16 && probe_fp16_mrt4();
        tier_label_ = use_fp16_ ? "OpenGL MRT4-FP16" : "OpenGL MRT4-FP32";

        if (!compile(VP_VS, use_fp16_ ? VP_CONV1X1_MRT4_FP16_FS : VP_CONV1X1_MRT4_FP32_FS, p1x1_.p)) return false;
        p1x1_.uInA = glGetUniformLocation(p1x1_.p, "uInA");
        p1x1_.uInB = glGetUniformLocation(p1x1_.p, "uInB");
        p1x1_.uRes = glGetUniformLocation(p1x1_.p, "uRes");
        p1x1_.uW = glGetUniformLocation(p1x1_.p, "uW");
        p1x1_.uBias = glGetUniformLocation(p1x1_.p, "uBias");
        p1x1_.uHin = glGetUniformLocation(p1x1_.p, "uHin");
        p1x1_.uHout = glGetUniformLocation(p1x1_.p, "uHout");
        p1x1_.uInAC4 = glGetUniformLocation(p1x1_.p, "uInAC4");
        p1x1_.uInBC4 = glGetUniformLocation(p1x1_.p, "uInBC4");
        p1x1_.uStride = glGetUniformLocation(p1x1_.p, "uStride");
        p1x1_.uAct = glGetUniformLocation(p1x1_.p, "uAct");
        p1x1_.uAddRes = glGetUniformLocation(p1x1_.p, "uAddRes");
        p1x1_.uInAOff = glGetUniformLocation(p1x1_.p, "uInAOff");
        p1x1_.uInBOff = glGetUniformLocation(p1x1_.p, "uInBOff");

        if (!compile(VP_VS, use_fp16_ ? VP_CONV3X3_MRT4_FP16_FS : VP_CONV3X3_MRT4_FP32_FS, p3x3_.p)) return false;
        p3x3_.uInA = glGetUniformLocation(p3x3_.p, "uInA");
        p3x3_.uInB = glGetUniformLocation(p3x3_.p, "uInB");
        p3x3_.uW = glGetUniformLocation(p3x3_.p, "uW");
        p3x3_.uBias = glGetUniformLocation(p3x3_.p, "uBias");
        p3x3_.uHin = glGetUniformLocation(p3x3_.p, "uHin");
        p3x3_.uWin = glGetUniformLocation(p3x3_.p, "uWin");
        p3x3_.uHout = glGetUniformLocation(p3x3_.p, "uHout");
        p3x3_.uInC4 = glGetUniformLocation(p3x3_.p, "uInC4");
        p3x3_.uStride = glGetUniformLocation(p3x3_.p, "uStride");
        p3x3_.uAct = glGetUniformLocation(p3x3_.p, "uAct");
        p3x3_.uAddInB = glGetUniformLocation(p3x3_.p, "uAddInB");
        p3x3_.uInAOff = glGetUniformLocation(p3x3_.p, "uInAOff");
        p3x3_.uInBOff = glGetUniformLocation(p3x3_.p, "uInBOff");

        if (!compile(VP_VS, VP_STATS_POOL_FS, ppool_.p)) return false;
        ppool_.uIn = glGetUniformLocation(ppool_.p, "uIn");
        ppool_.uW = glGetUniformLocation(ppool_.p, "uW");

        GLenum afmt = use_fp16_ ? GL_RGBA16F : GL_RGBA32F;
        GLenum atype = use_fp16_ ? GL_HALF_FLOAT : GL_FLOAT;
        dummy_arr_ = mk_tex_arr(1, 1, 4, afmt, GL_RGBA, atype);
        t_pool_ = mk_tex2d(10, 256, GL_RGBA32F, GL_RGBA, GL_FLOAT, nullptr);

        auto up_aff = [&](const VpAffBlock& s) -> GlAff { return {upload_conv(s.att0), upload_conv(s.att3)}; };
        auto up_stage = [&](const std::vector<VpRes2Block>& s, std::vector<GlBlock>& d) {
            d.resize(s.size());
            for (size_t i = 0; i < s.size(); i++) {
                d[i].conv1 = upload_conv(s[i].conv1);
                d[i].convs0 = upload_conv(s[i].convs0);
                d[i].has_aff = s[i].has_aff;
                if (s[i].has_aff) d[i].aff = up_aff(s[i].aff);
                d[i].convs1 = upload_conv(s[i].convs1);
                d[i].conv3 = upload_conv(s[i].conv3);
                d[i].has_shortcut = s[i].has_shortcut;
                if (s[i].has_shortcut) d[i].shortcut = upload_conv(s[i].shortcut);
            }
        };

        stem_ = upload_conv(model.stem);
        up_stage(model.layer1, layer1_);
        up_stage(model.layer2, layer2_);
        ds1_ = upload_conv(model.ds1);
        fuse12_ = up_aff(model.fuse12);
        up_stage(model.layer3, layer3_);
        ds2_ = upload_conv(model.ds2);
        fuse123_ = up_aff(model.fuse123);
        up_stage(model.layer4, layer4_);
        ds3_ = upload_conv(model.ds3);
        fuse1234_ = up_aff(model.fuse1234);

        if (!ensure_capacity(std::max(initial_max_T, 320))) return false;
        glFinish();
    }
    return true;
}

void VpGlesRuntime::destroy_stage_tex(StageTex& s) {
    auto d = [](TexFbo& rt) {
        if (rt.fbo) { glDeleteFramebuffers(1, &rt.fbo); rt.fbo = 0; }
        if (rt.tex) { glDeleteTextures(1, &rt.tex); rt.tex = 0; }
    };
    d(s.a); d(s.b); d(s.t); d(s.y0); d(s.y1); d(s.sc); d(s.fuse); d(s.aff);
}

bool VpGlesRuntime::ensure_capacity(int need_T) {
    if (max_T_ >= need_T && t_in_ != 0) return true;
    if (t_in_) { glDeleteTextures(1, &t_in_); t_in_ = 0; }
    destroy_stage_tex(st1_); destroy_stage_tex(st2_); destroy_stage_tex(st3_); destroy_stage_tex(st4_);

    int cap1 = std::max(need_T, 320);
    int cap2 = (cap1 + 1) / 2;
    int cap3 = (cap2 + 1) / 2;
    int cap4 = (cap3 + 1) / 2;
    GLenum afmt = use_fp16_ ? GL_RGBA16F : GL_RGBA32F;
    GLenum atype = use_fp16_ ? GL_HALF_FLOAT : GL_FLOAT;

    t_in_ = mk_tex_arr(cap1, 80, 4, GL_RGBA32F, GL_RGBA, GL_FLOAT);
    // Every stage texture has depth=4 (MRT4) and a dedicated pre-bound FBO (zero FBO mutation during run!)
    auto mk_stage = [&](StageTex& s, int w, int h, int c_out_16, bool need_aff) {
        int c_mid_16 = c_out_16 / 2;
        int c_sub_16 = c_mid_16 / 2;
        s.a    = mk_rt_arr(w, h * c_out_16, afmt, GL_RGBA, atype);
        s.b    = mk_rt_arr(w, h * c_out_16, afmt, GL_RGBA, atype);
        s.t    = mk_rt_arr(w, h * c_mid_16, afmt, GL_RGBA, atype);
        s.y0   = mk_rt_arr(w, h * c_sub_16, afmt, GL_RGBA, atype);
        s.y1   = mk_rt_arr(w, h * c_sub_16, afmt, GL_RGBA, atype);
        s.sc   = mk_rt_arr(w, h * c_out_16, afmt, GL_RGBA, atype);
        s.fuse = mk_rt_arr(w, h * c_out_16, afmt, GL_RGBA, atype);
        if (need_aff) s.aff = mk_rt_arr(w, h * std::max(1, c_out_16 / 4), afmt, GL_RGBA, atype);
    };
    mk_stage(st1_, cap1, 80, 4, false);
    mk_stage(st2_, cap2, 40, 8, true);
    mk_stage(st3_, cap3, 20, 16, true);
    mk_stage(st4_, cap4, 10, 32, true);
    max_T_ = cap1;
    return true;
}

void VpGlesRuntime::draw_mrt4(const TexFbo& out_rt, int w, int h_folded) {
    glBindFramebuffer(GL_FRAMEBUFFER, out_rt.fbo);
    glViewport(0, 0, w, h_folded);
    glDrawArrays(GL_TRIANGLES, 0, 3);
}

void VpGlesRuntime::run_1x1(GLuint inA, GLuint inB, GLuint res, const TexFbo& out_rt,
                            int Hin, int Hout, int Wout, const GlConv& c,
                            int inA_c4, int inB_c4, int act, int add_res, int inA_off, int inB_off) {
    glUseProgram(p1x1_.p);
    glActiveTexture(GL_TEXTURE0); glBindTexture(GL_TEXTURE_2D_ARRAY, inA);
    glActiveTexture(GL_TEXTURE1); glBindTexture(GL_TEXTURE_2D_ARRAY, inB ? inB : dummy_arr_);
    glActiveTexture(GL_TEXTURE2); glBindTexture(GL_TEXTURE_2D_ARRAY, res ? res : dummy_arr_);
    glActiveTexture(GL_TEXTURE3); glBindTexture(GL_TEXTURE_2D, c.w_tex);
    glActiveTexture(GL_TEXTURE4); glBindTexture(GL_TEXTURE_2D, c.b_tex);
    glUniform1i(p1x1_.uInA, 0);
    glUniform1i(p1x1_.uInB, 1);
    glUniform1i(p1x1_.uRes, 2);
    glUniform1i(p1x1_.uW, 3);
    glUniform1i(p1x1_.uBias, 4);
    glUniform1i(p1x1_.uHin, Hin);
    glUniform1i(p1x1_.uHout, Hout);
    glUniform1i(p1x1_.uInAC4, inA_c4);
    glUniform1i(p1x1_.uInBC4, inB_c4);
    glUniform1i(p1x1_.uStride, c.stride);
    glUniform1i(p1x1_.uAct, act);
    glUniform1i(p1x1_.uAddRes, add_res);
    glUniform1i(p1x1_.uInAOff, inA_off);
    glUniform1i(p1x1_.uInBOff, inB_off);

    int oc16 = (c.C_out + 15) / 16;
    draw_mrt4(out_rt, Wout, Hout * oc16);

    glActiveTexture(GL_TEXTURE0); glBindTexture(GL_TEXTURE_2D_ARRAY, 0);
    glActiveTexture(GL_TEXTURE1); glBindTexture(GL_TEXTURE_2D_ARRAY, 0);
    glActiveTexture(GL_TEXTURE2); glBindTexture(GL_TEXTURE_2D_ARRAY, 0);
}

void VpGlesRuntime::run_3x3(GLuint inA, GLuint inB, const TexFbo& out_rt,
                            int Hin, int Win, int Hout, int Wout, const GlConv& c,
                            int act, int add_inB, int inA_off, int inB_off) {
    glUseProgram(p3x3_.p);
    glActiveTexture(GL_TEXTURE0); glBindTexture(GL_TEXTURE_2D_ARRAY, inA);
    glActiveTexture(GL_TEXTURE1); glBindTexture(GL_TEXTURE_2D_ARRAY, inB ? inB : dummy_arr_);
    glActiveTexture(GL_TEXTURE2); glBindTexture(GL_TEXTURE_2D, c.w_tex);
    glActiveTexture(GL_TEXTURE3); glBindTexture(GL_TEXTURE_2D, c.b_tex);
    glUniform1i(p3x3_.uInA, 0);
    glUniform1i(p3x3_.uInB, 1);
    glUniform1i(p3x3_.uW, 2);
    glUniform1i(p3x3_.uBias, 3);
    glUniform1i(p3x3_.uHin, Hin);
    glUniform1i(p3x3_.uWin, Win);
    glUniform1i(p3x3_.uHout, Hout);
    glUniform1i(p3x3_.uInC4, (c.C_in + 3) / 4);
    glUniform1i(p3x3_.uStride, c.stride);
    glUniform1i(p3x3_.uAct, act);
    glUniform1i(p3x3_.uAddInB, add_inB);
    glUniform1i(p3x3_.uInAOff, inA_off);
    glUniform1i(p3x3_.uInBOff, inB_off);

    int oc16 = (c.C_out + 15) / 16;
    draw_mrt4(out_rt, Wout, Hout * oc16);

    glActiveTexture(GL_TEXTURE0); glBindTexture(GL_TEXTURE_2D_ARRAY, 0);
    glActiveTexture(GL_TEXTURE1); glBindTexture(GL_TEXTURE_2D_ARRAY, 0);
}

bool VpGlesRuntime::run(const float* x_t80, int T, std::vector<float>& emb_out) {
    EglGuard guard(dpy_, surf_, ctx_);
    if (!guard.ok) return false;
    if (!ensure_capacity(T)) return false;
    glBindVertexArray(vao_);

    std::vector<float> in_rgba(size_t(80) * T * 4, 0.0f);
    for (int h = 0; h < 80; h++) {
        float* row = in_rgba.data() + size_t(h) * T * 4;
        for (int w = 0; w < T; w++) row[w * 4] = x_t80[size_t(w) * 80 + h];
    }
    glBindTexture(GL_TEXTURE_2D_ARRAY, t_in_);
    glPixelStorei(GL_UNPACK_ALIGNMENT, 1);
    glTexSubImage3D(GL_TEXTURE_2D_ARRAY, 0, 0, 0, 0, T, 80, 1, GL_RGBA, GL_FLOAT, in_rgba.data());

    int H1 = 80, W1 = T;
    int H2 = 40, W2 = (W1 + 1) / 2;
    int H3 = 20, W3 = (W2 + 1) / 2;
    int H4 = 10, W4 = (W3 + 1) / 2;

    // Stem: 1 single MRT4 draw!
    run_3x3(t_in_, 0, st1_.a, H1, W1, H1, W1, stem_, 1, 0, 0, 0);

    auto run_block = [&](const GlBlock& B, StageTex& st, GLuint in_tex, const TexFbo& out_rt, int Hin, int Win, int Hout, int Wout) {
        int sub_c4 = B.convs0.C_in / 4;
        int in_c4 = B.conv1.C_in / 4;
        run_1x1(in_tex, 0, 0, st.t, Hin, Hout, Wout, B.conv1, in_c4, 0, 2, 0, 0, 0);
        run_3x3(st.t.tex, 0, st.y0, Hout, Wout, Hout, Wout, B.convs0, 2, 0, 0, 0);
        if (B.has_aff) {
            run_1x1(st.y0.tex, st.t.tex, 0, st.aff, Hout, Hout, Wout, B.aff.att0, sub_c4, sub_c4, 3, 0, 0, sub_c4);
            run_1x1(st.aff.tex, st.y0.tex, st.t.tex, st.sc, Hout, Hout, Wout, B.aff.att3, B.aff.att3.C_in / 4, 0, 4, 0, 0, sub_c4);
            run_3x3(st.sc.tex, 0, st.y1, Hout, Wout, Hout, Wout, B.convs1, 2, 0, 0, 0);
        } else {
            run_3x3(st.y0.tex, st.t.tex, st.y1, Hout, Wout, Hout, Wout, B.convs1, 2, 1, 0, sub_c4);
        }
        GLuint res_tex = in_tex;
        if (B.has_shortcut) {
            run_1x1(in_tex, 0, 0, st.sc, Hin, Hout, Wout, B.shortcut, in_c4, 0, 0, 0, 0, 0);
            res_tex = st.sc.tex;
        }
        run_1x1(st.y0.tex, st.y1.tex, res_tex, out_rt, Hout, Hout, Wout, B.conv3, sub_c4, sub_c4, 2, 1, 0, 0);
    };

    auto run_fuse = [&](const GlAff& F, StageTex& st, GLuint a_tex, GLuint b_tex, const TexFbo& out_rt, int H, int W) {
        int c4 = F.att3.C_out / 4;
        run_1x1(a_tex, b_tex, 0, st.aff, H, H, W, F.att0, c4, c4, 3, 0, 0, 0);
        run_1x1(st.aff.tex, a_tex, b_tex, out_rt, H, H, W, F.att3, F.att3.C_in / 4, 0, 4, 0, 0, 0);
    };

    run_block(layer1_[0], st1_, st1_.a.tex, st1_.b, H1, W1, H1, W1);
    run_block(layer1_[1], st1_, st1_.b.tex, st1_.a, H1, W1, H1, W1);
    run_block(layer1_[2], st1_, st1_.a.tex, st1_.fuse, H1, W1, H1, W1);
    glFlush();

    run_block(layer2_[0], st2_, st1_.fuse.tex, st2_.a, H1, W1, H2, W2);
    run_block(layer2_[1], st2_, st2_.a.tex, st2_.b, H2, W2, H2, W2);
    run_block(layer2_[2], st2_, st2_.b.tex, st2_.a, H2, W2, H2, W2);
    run_block(layer2_[3], st2_, st2_.a.tex, st2_.b, H2, W2, H2, W2);
    run_3x3(st1_.fuse.tex, 0, st2_.sc, H1, W1, H2, W2, ds1_, 0, 0, 0, 0);
    run_fuse(fuse12_, st2_, st2_.b.tex, st2_.sc.tex, st2_.fuse, H2, W2);
    glFlush();

    run_block(layer3_[0], st3_, st2_.b.tex, st3_.a, H2, W2, H3, W3);
    run_block(layer3_[1], st3_, st3_.a.tex, st3_.b, H3, W3, H3, W3);
    run_block(layer3_[2], st3_, st3_.b.tex, st3_.a, H3, W3, H3, W3);
    run_block(layer3_[3], st3_, st3_.a.tex, st3_.b, H3, W3, H3, W3);
    run_block(layer3_[4], st3_, st3_.b.tex, st3_.a, H3, W3, H3, W3);
    run_block(layer3_[5], st3_, st3_.a.tex, st3_.b, H3, W3, H3, W3);
    run_3x3(st2_.fuse.tex, 0, st3_.sc, H2, W2, H3, W3, ds2_, 0, 0, 0, 0);
    run_fuse(fuse123_, st3_, st3_.b.tex, st3_.sc.tex, st3_.fuse, H3, W3);
    glFlush();

    run_block(layer4_[0], st4_, st3_.b.tex, st4_.a, H3, W3, H4, W4);
    run_block(layer4_[1], st4_, st4_.a.tex, st4_.b, H4, W4, H4, W4);
    run_block(layer4_[2], st4_, st4_.b.tex, st4_.a, H4, W4, H4, W4);
    run_3x3(st3_.fuse.tex, 0, st4_.sc, H3, W3, H4, W4, ds3_, 0, 0, 0, 0);
    run_fuse(fuse1234_, st4_, st4_.a.tex, st4_.sc.tex, st4_.b, H4, W4);

    // Temporal Stats Pooling -> t_pool_ (10 x 256 RGBA32F)
    glUseProgram(ppool_.p);
    glActiveTexture(GL_TEXTURE0); glBindTexture(GL_TEXTURE_2D_ARRAY, st4_.b.tex);
    glUniform1i(ppool_.uIn, 0);
    glUniform1i(ppool_.uW, W4);
    glBindFramebuffer(GL_FRAMEBUFFER, fbo_);
    glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, t_pool_, 0);
    GLenum b0 = GL_COLOR_ATTACHMENT0;
    glDrawBuffers(1, &b0);
    glViewport(0, 0, 10, 256);
    glDrawArrays(GL_TRIANGLES, 0, 3);
    glActiveTexture(GL_TEXTURE0); glBindTexture(GL_TEXTURE_2D_ARRAY, 0);

    std::vector<float> raw(10 * 256 * 4, 0.0f);
    glPixelStorei(GL_PACK_ALIGNMENT, 1);
    glReadPixels(0, 0, 10, 256, GL_RGBA, GL_FLOAT, raw.data());

    std::vector<float> pooled(10240, 0.0f);
    for (int c4 = 0; c4 < 128; c4++) {
        for (int h = 0; h < 10; h++) {
            const float* m = raw.data() + (size_t(c4) * 10 + h) * 4;
            const float* s = raw.data() + (size_t(128 + c4) * 10 + h) * 4;
            for (int k = 0; k < 4; k++) {
                int c = c4 * 4 + k;
                pooled[size_t(c) * 10 + h] = m[k];
                pooled[5120 + size_t(c) * 10 + h] = s[k];
            }
        }
    }

    vp_run_seg1_gemm(seg1_host_, pooled.data(), emb_out);
    return true;
}

void VpGlesRuntime::destroy() {
    if (dpy_ != EGL_NO_DISPLAY && ctx_ != EGL_NO_CONTEXT) {
        {
            EglGuard guard(dpy_, surf_, ctx_);
            if (guard.ok) {
                if (!model_texs_.empty()) {
                    glDeleteTextures(static_cast<GLsizei>(model_texs_.size()), model_texs_.data());
                    model_texs_.clear();
                }
                if (t_in_) { glDeleteTextures(1, &t_in_); t_in_ = 0; }
                if (t_pool_) { glDeleteTextures(1, &t_pool_); t_pool_ = 0; }
                if (dummy_arr_) { glDeleteTextures(1, &dummy_arr_); dummy_arr_ = 0; }
                destroy_stage_tex(st1_); destroy_stage_tex(st2_); destroy_stage_tex(st3_); destroy_stage_tex(st4_);
                if (p1x1_.p) { glDeleteProgram(p1x1_.p); p1x1_.p = 0; }
                if (p3x3_.p) { glDeleteProgram(p3x3_.p); p3x3_.p = 0; }
                if (ppool_.p) { glDeleteProgram(ppool_.p); ppool_.p = 0; }
                if (fbo_) { glDeleteFramebuffers(1, &fbo_); fbo_ = 0; }
                if (fbo_mrt4_) { glDeleteFramebuffers(1, &fbo_mrt4_); fbo_mrt4_ = 0; }
                if (vao_) { glDeleteVertexArrays(1, &vao_); vao_ = 0; }
            }
        }
        eglDestroyContext(dpy_, ctx_);
        ctx_ = EGL_NO_CONTEXT;
    }
    if (dpy_ != EGL_NO_DISPLAY && surf_ != EGL_NO_SURFACE) { eglDestroySurface(dpy_, surf_); surf_ = EGL_NO_SURFACE; }
    if (dpy_ != EGL_NO_DISPLAY) { eglTerminate(dpy_); dpy_ = EGL_NO_DISPLAY; }
    max_T_ = 0;
}

#else
VpGlesRuntime::~VpGlesRuntime() {}
bool VpGlesRuntime::init(const Eres2NetModel&, int, bool) { return false; }
bool VpGlesRuntime::run(const float*, int, std::vector<float>&) { return false; }
void VpGlesRuntime::destroy() {}
#endif
