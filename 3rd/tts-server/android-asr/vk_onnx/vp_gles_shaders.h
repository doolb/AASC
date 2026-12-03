#pragma once
// 声纹MRT4着色器定义，供OpenGL执行与Vulkan构建转换共用。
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
