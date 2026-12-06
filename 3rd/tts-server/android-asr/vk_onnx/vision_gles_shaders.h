#pragma once

// OpenGL ES 3.00 MRT4-FP16 通用视觉计算片元着色器集合
// 所有 4D 激活张量存储在 GL_TEXTURE_2D_ARRAY(W, H, C4) 的 RGBA16F 中（天然 NC4HW4-FP16）
// 单次渲染 Pass 同时输出 4 个 RGBA16F 附件（16 输出通道）

static const char* VISION_GLES_VS = R"(#version 300 es
void main() {
    vec2 p = vec2((gl_VertexID == 1) ? 3.0 : -1.0, (gl_VertexID == 2) ? 3.0 : -1.0);
    gl_Position = vec4(p, 0.0, 1.0);
}
)";

// 1. 通用 2D Conv MRT4-FP16 (1x1 / 3x3 / 5x5 / stride / pad / dilation + 融合激活)
// uW: 2D RGBA16F 纹理，尺寸 (ic4 * 4 * kh * kw, oc4)，每像素 4 通道对应 1 个输入通道到 4 个输出通道的权重
static const char* VISION_CONV_MRT4_FS = R"(#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler2DArray;

uniform sampler2DArray uIn;
uniform sampler2D uW;
uniform sampler2D uBias;
uniform int uIh, uIw, uIc4;
uniform int uOc4, uOc4Base;
uniform int uKh, uKw, uSh, uSw, uPh, uPw, uDh, uDw;
uniform int uHasBias, uAct;

layout(location = 0) out vec4 o0;
layout(location = 1) out vec4 o1;
layout(location = 2) out vec4 o2;
layout(location = 3) out vec4 o3;

vec4 apply_act(vec4 v, int act) {
    if (act == 1) return max(v, vec4(0.0));
    if (act == 2) return v / (vec4(1.0) + exp(-v));
    if (act == 3) return vec4(1.0) / (vec4(1.0) + exp(-v));
    if (act == 4) return clamp(v * 0.2 + 0.5, vec4(0.0), vec4(1.0));
    return v;
}

void main() {
    int ox = int(gl_FragCoord.x);
    int oy = int(gl_FragCoord.y);
    int c0 = uOc4Base;
    int c1 = min(uOc4Base + 1, uOc4 - 1);
    int c2 = min(uOc4Base + 2, uOc4 - 1);
    int c3 = min(uOc4Base + 3, uOc4 - 1);

    vec4 a0 = (uHasBias != 0) ? texelFetch(uBias, ivec2(c0, 0), 0) : vec4(0.0);
    vec4 a1 = (uHasBias != 0) ? texelFetch(uBias, ivec2(c1, 0), 0) : vec4(0.0);
    vec4 a2 = (uHasBias != 0) ? texelFetch(uBias, ivec2(c2, 0), 0) : vec4(0.0);
    vec4 a3 = (uHasBias != 0) ? texelFetch(uBias, ivec2(c3, 0), 0) : vec4(0.0);

    int iy0 = oy * uSh - uPh;
    int ix0 = ox * uSw - uPw;
    int ic4_4 = uIc4 * 4;

    for (int ky = 0; ky < uKh; ++ky) {
        int iy = iy0 + ky * uDh;
        if (iy < 0 || iy >= uIh) continue;
        for (int kx = 0; kx < uKw; ++kx) {
            int ix = ix0 + kx * uDw;
            if (ix < 0 || ix >= uIw) continue;
            int k_base = (ky * uKw + kx) * ic4_4;
            for (int iz = 0; iz < uIc4; ++iz) {
                vec4 x = texelFetch(uIn, ivec3(ix, iy, iz), 0);
                int wx = k_base + iz * 4;

                a0 += texelFetch(uW, ivec2(wx + 0, c0), 0) * x.x
                    + texelFetch(uW, ivec2(wx + 1, c0), 0) * x.y
                    + texelFetch(uW, ivec2(wx + 2, c0), 0) * x.z
                    + texelFetch(uW, ivec2(wx + 3, c0), 0) * x.w;

                a1 += texelFetch(uW, ivec2(wx + 0, c1), 0) * x.x
                    + texelFetch(uW, ivec2(wx + 1, c1), 0) * x.y
                    + texelFetch(uW, ivec2(wx + 2, c1), 0) * x.z
                    + texelFetch(uW, ivec2(wx + 3, c1), 0) * x.w;

                a2 += texelFetch(uW, ivec2(wx + 0, c2), 0) * x.x
                    + texelFetch(uW, ivec2(wx + 1, c2), 0) * x.y
                    + texelFetch(uW, ivec2(wx + 2, c2), 0) * x.z
                    + texelFetch(uW, ivec2(wx + 3, c2), 0) * x.w;

                a3 += texelFetch(uW, ivec2(wx + 0, c3), 0) * x.x
                    + texelFetch(uW, ivec2(wx + 1, c3), 0) * x.y
                    + texelFetch(uW, ivec2(wx + 2, c3), 0) * x.z
                    + texelFetch(uW, ivec2(wx + 3, c3), 0) * x.w;
            }
        }
    }

    o0 = apply_act(a0, uAct);
    o1 = apply_act(a1, uAct);
    o2 = apply_act(a2, uAct);
    o3 = apply_act(a3, uAct);
}
)";

// 2. Depthwise Conv2D MRT4-FP16 (uW: (kh * kw, oc4))
static const char* VISION_CONV_DW_MRT4_FS = R"(#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler2DArray;

uniform sampler2DArray uIn;
uniform sampler2D uW;
uniform sampler2D uBias;
uniform int uIh, uIw, uOc4, uOc4Base;
uniform int uKh, uKw, uSh, uSw, uPh, uPw, uDh, uDw;
uniform int uHasBias, uAct;

layout(location = 0) out vec4 o0;
layout(location = 1) out vec4 o1;
layout(location = 2) out vec4 o2;
layout(location = 3) out vec4 o3;

vec4 apply_act(vec4 v, int act) {
    if (act == 1) return max(v, vec4(0.0));
    if (act == 2) return v / (vec4(1.0) + exp(-v));
    if (act == 3) return vec4(1.0) / (vec4(1.0) + exp(-v));
    if (act == 4) return clamp(v * 0.2 + 0.5, vec4(0.0), vec4(1.0));
    return v;
}

void main() {
    int ox = int(gl_FragCoord.x);
    int oy = int(gl_FragCoord.y);
    int c0 = uOc4Base;
    int c1 = min(uOc4Base + 1, uOc4 - 1);
    int c2 = min(uOc4Base + 2, uOc4 - 1);
    int c3 = min(uOc4Base + 3, uOc4 - 1);

    vec4 a0 = (uHasBias != 0) ? texelFetch(uBias, ivec2(c0, 0), 0) : vec4(0.0);
    vec4 a1 = (uHasBias != 0) ? texelFetch(uBias, ivec2(c1, 0), 0) : vec4(0.0);
    vec4 a2 = (uHasBias != 0) ? texelFetch(uBias, ivec2(c2, 0), 0) : vec4(0.0);
    vec4 a3 = (uHasBias != 0) ? texelFetch(uBias, ivec2(c3, 0), 0) : vec4(0.0);

    int iy0 = oy * uSh - uPh;
    int ix0 = ox * uSw - uPw;
    for (int ky = 0; ky < uKh; ++ky) {
        int iy = iy0 + ky * uDh;
        if (iy < 0 || iy >= uIh) continue;
        for (int kx = 0; kx < uKw; ++kx) {
            int ix = ix0 + kx * uDw;
            if (ix < 0 || ix >= uIw) continue;
            int kidx = ky * uKw + kx;
            a0 += texelFetch(uIn, ivec3(ix, iy, c0), 0) * texelFetch(uW, ivec2(kidx, c0), 0);
            a1 += texelFetch(uIn, ivec3(ix, iy, c1), 0) * texelFetch(uW, ivec2(kidx, c1), 0);
            a2 += texelFetch(uIn, ivec3(ix, iy, c2), 0) * texelFetch(uW, ivec2(kidx, c2), 0);
            a3 += texelFetch(uIn, ivec3(ix, iy, c3), 0) * texelFetch(uW, ivec2(kidx, c3), 0);
        }
    }
    o0 = apply_act(a0, uAct);
    o1 = apply_act(a1, uAct);
    o2 = apply_act(a2, uAct);
    o3 = apply_act(a3, uAct);
}
)";

// 3. ConvTranspose2D MRT4-FP16 (用于 OCR det 2x 上采样)
static const char* VISION_CONV_TR_MRT4_FS = R"(#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler2DArray;

uniform sampler2DArray uIn;
uniform sampler2D uW;
uniform sampler2D uBias;
uniform int uIh, uIw, uIc4, uOc4, uOc4Base;
uniform int uKh, uKw, uSh, uSw, uPh, uPw, uHasBias;

layout(location = 0) out vec4 o0;
layout(location = 1) out vec4 o1;
layout(location = 2) out vec4 o2;
layout(location = 3) out vec4 o3;

void main() {
    int ox = int(gl_FragCoord.x);
    int oy = int(gl_FragCoord.y);
    int c0 = uOc4Base;
    int c1 = min(uOc4Base + 1, uOc4 - 1);
    int c2 = min(uOc4Base + 2, uOc4 - 1);
    int c3 = min(uOc4Base + 3, uOc4 - 1);

    vec4 a0 = (uHasBias != 0) ? texelFetch(uBias, ivec2(c0, 0), 0) : vec4(0.0);
    vec4 a1 = (uHasBias != 0) ? texelFetch(uBias, ivec2(c1, 0), 0) : vec4(0.0);
    vec4 a2 = (uHasBias != 0) ? texelFetch(uBias, ivec2(c2, 0), 0) : vec4(0.0);
    vec4 a3 = (uHasBias != 0) ? texelFetch(uBias, ivec2(c3, 0), 0) : vec4(0.0);

    int ic4_4 = uIc4 * 4;
    for (int ky = 0; ky < uKh; ++ky) {
        int ty = oy + uPh - ky;
        if (ty < 0 || (ty % uSh) != 0) continue;
        int iy = ty / uSh;
        if (iy >= uIh) continue;
        for (int kx = 0; kx < uKw; ++kx) {
            int tx = ox + uPw - kx;
            if (tx < 0 || (tx % uSw) != 0) continue;
            int ix = tx / uSw;
            if (ix >= uIw) continue;
            int k_base = (ky * uKw + kx) * ic4_4;
            for (int iz = 0; iz < uIc4; ++iz) {
                vec4 x = texelFetch(uIn, ivec3(ix, iy, iz), 0);
                int wx = k_base + iz * 4;
                a0 += texelFetch(uW, ivec2(wx + 0, c0), 0) * x.x + texelFetch(uW, ivec2(wx + 1, c0), 0) * x.y
                    + texelFetch(uW, ivec2(wx + 2, c0), 0) * x.z + texelFetch(uW, ivec2(wx + 3, c0), 0) * x.w;
                a1 += texelFetch(uW, ivec2(wx + 0, c1), 0) * x.x + texelFetch(uW, ivec2(wx + 1, c1), 0) * x.y
                    + texelFetch(uW, ivec2(wx + 2, c1), 0) * x.z + texelFetch(uW, ivec2(wx + 3, c1), 0) * x.w;
                a2 += texelFetch(uW, ivec2(wx + 0, c2), 0) * x.x + texelFetch(uW, ivec2(wx + 1, c2), 0) * x.y
                    + texelFetch(uW, ivec2(wx + 2, c2), 0) * x.z + texelFetch(uW, ivec2(wx + 3, c2), 0) * x.w;
                a3 += texelFetch(uW, ivec2(wx + 0, c3), 0) * x.x + texelFetch(uW, ivec2(wx + 1, c3), 0) * x.y
                    + texelFetch(uW, ivec2(wx + 2, c3), 0) * x.z + texelFetch(uW, ivec2(wx + 3, c3), 0) * x.w;
            }
        }
    }
    o0 = a0; o1 = a1; o2 = a2; o3 = a3;
}
)";

// 4. 池化 MRT4-FP16 (mode: 0=MaxPool, 1=AvgPool, 2=GlobalAvgPool)
static const char* VISION_POOL_MRT4_FS = R"(#version 300 es
precision highp float;
precision highp int;
precision highp sampler2DArray;

uniform sampler2DArray uIn;
uniform int uMode, uIh, uIw, uC4, uC4Base;
uniform int uKh, uKw, uSh, uSw, uPh, uPw;

layout(location = 0) out vec4 o0;
layout(location = 1) out vec4 o1;
layout(location = 2) out vec4 o2;
layout(location = 3) out vec4 o3;

vec4 pool_layer(int ch, int ox, int oy) {
    if (uMode == 2) {
        vec4 s = vec4(0.0);
        for (int y = 0; y < uIh; ++y)
            for (int x = 0; x < uIw; ++x)
                s += texelFetch(uIn, ivec3(x, y, ch), 0);
        return s / float(uIh * uIw);
    }
    if (uMode == 0) {
        vec4 m = vec4(-65000.0);
        for (int ky = 0; ky < uKh; ++ky) {
            int iy = oy * uSh - uPh + ky;
            if (iy < 0 || iy >= uIh) continue;
            for (int kx = 0; kx < uKw; ++kx) {
                int ix = ox * uSw - uPw + kx;
                if (ix < 0 || ix >= uIw) continue;
                m = max(m, texelFetch(uIn, ivec3(ix, iy, ch), 0));
            }
        }
        return m;
    }
    vec4 s = vec4(0.0);
    int cnt = 0;
    for (int ky = 0; ky < uKh; ++ky) {
        int iy = oy * uSh - uPh + ky;
        if (iy < 0 || iy >= uIh) continue;
        for (int kx = 0; kx < uKw; ++kx) {
            int ix = ox * uSw - uPw + kx;
            if (ix < 0 || ix >= uIw) continue;
            s += texelFetch(uIn, ivec3(ix, iy, ch), 0);
            cnt += 1;
        }
    }
    return (cnt > 0) ? (s / float(cnt)) : vec4(0.0);
}

void main() {
    int ox = int(gl_FragCoord.x);
    int oy = int(gl_FragCoord.y);
    o0 = pool_layer(uC4Base, ox, oy);
    o1 = pool_layer(min(uC4Base + 1, uC4 - 1), ox, oy);
    o2 = pool_layer(min(uC4Base + 2, uC4 - 1), ox, oy);
    o3 = pool_layer(min(uC4Base + 3, uC4 - 1), ox, oy);
}
)";

// 5. 逐元素二元广播 + 一元激活 MRT4-FP16
// uOp: 0=Add, 1=Sub, 2=Mul, 3=Div, 4=Pow, 10=Relu, 11=Sigmoid, 12=HardSigmoid, 13=Clip, 14=Erf, 15=Sqrt
static const char* VISION_ELEM_MRT4_FS = R"(#version 300 es
precision highp float;
precision highp int;
precision highp sampler2DArray;

uniform sampler2DArray uA;
uniform sampler2DArray uB;
uniform int uOp, uC4, uC4Base;
uniform int uAh, uAw, uAc4, uAc1;
uniform int uBh, uBw, uBc4, uBc1;
uniform float uP0, uP1;

layout(location = 0) out vec4 o0;
layout(location = 1) out vec4 o1;
layout(location = 2) out vec4 o2;
layout(location = 3) out vec4 o3;

vec4 fast_erf4(vec4 x) {
    vec4 s = mix(vec4(1.0), vec4(-1.0), lessThan(x, vec4(0.0)));
    vec4 a = abs(x);
    vec4 t = vec4(1.0) / (vec4(1.0) + 0.3275911 * a);
    vec4 poly = (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t;
    return s * (vec4(1.0) - poly * exp(-a * a));
}

vec4 fetch_bc(sampler2DArray tex, int ox, int oy, int c4, int th, int tw, int tc4, int tc1) {
    int x = (tw == 1) ? 0 : ox;
    int y = (th == 1) ? 0 : oy;
    int z = (tc1 != 0) ? 0 : c4;
    vec4 v = texelFetch(tex, ivec3(x, y, z), 0);
    return (tc1 != 0) ? vec4(v.x) : v;
}

vec4 eval_layer(int ox, int oy, int c4) {
    vec4 a = fetch_bc(uA, ox, oy, c4, uAh, uAw, uAc4, uAc1);
    if (uOp >= 10) {
        if (uOp == 10) return max(a, vec4(0.0));
        if (uOp == 11) return vec4(1.0) / (vec4(1.0) + exp(-a));
        if (uOp == 12) return clamp(a * uP0 + uP1, vec4(0.0), vec4(1.0));
        if (uOp == 13) return clamp(a, vec4(uP0), vec4(uP1));
        if (uOp == 14) return fast_erf4(a);
        if (uOp == 15) return sqrt(max(a, vec4(0.0)));
        return a;
    }
    vec4 b = fetch_bc(uB, ox, oy, c4, uBh, uBw, uBc4, uBc1);
    if (uOp == 0) return a + b;
    if (uOp == 1) return a - b;
    if (uOp == 2) return a * b;
    if (uOp == 3) return a / b;
    if (uOp == 4) return pow(a, b);
    return a;
}

void main() {
    int ox = int(gl_FragCoord.x);
    int oy = int(gl_FragCoord.y);
    o0 = eval_layer(ox, oy, uC4Base);
    o1 = eval_layer(ox, oy, min(uC4Base + 1, uC4 - 1));
    o2 = eval_layer(ox, oy, min(uC4Base + 2, uC4 - 1));
    o3 = eval_layer(ox, oy, min(uC4Base + 3, uC4 - 1));
}
)";

// 6. 2D Resize MRT4-FP16 (uMode: 0=nearest, 1=linear)
static const char* VISION_RESIZE_MRT4_FS = R"(#version 300 es
precision highp float;
precision highp int;
precision highp sampler2DArray;

uniform sampler2DArray uIn;
uniform int uIh, uIw, uOh, uOw, uC4, uC4Base, uMode, uCoordMode;

layout(location = 0) out vec4 o0;
layout(location = 1) out vec4 o1;
layout(location = 2) out vec4 o2;
layout(location = 3) out vec4 o3;

vec4 sample_layer(int ox, int oy, int c4) {
    if (uMode == 0) {
        int iy = clamp(int(floor(float(oy) * float(uIh) / float(uOh))), 0, uIh - 1);
        int ix = clamp(int(floor(float(ox) * float(uIw) / float(uOw))), 0, uIw - 1);
        return texelFetch(uIn, ivec3(ix, iy, c4), 0);
    }
    float sy = (uCoordMode == 1) ? ((float(oy) + 0.5) * float(uIh) / float(uOh) - 0.5) : (float(oy) * float(uIh) / float(uOh));
    float sx = (uCoordMode == 1) ? ((float(ox) + 0.5) * float(uIw) / float(uOw) - 0.5) : (float(ox) * float(uIw) / float(uOw));
    int y0 = int(floor(sy)), x0 = int(floor(sx));
    float fy = sy - float(y0), fx = sx - float(x0);
    int cy0 = clamp(y0, 0, uIh - 1), cy1 = clamp(y0 + 1, 0, uIh - 1);
    int cx0 = clamp(x0, 0, uIw - 1), cx1 = clamp(x0 + 1, 0, uIw - 1);
    vec4 v00 = texelFetch(uIn, ivec3(cx0, cy0, c4), 0);
    vec4 v10 = texelFetch(uIn, ivec3(cx1, cy0, c4), 0);
    vec4 v01 = texelFetch(uIn, ivec3(cx0, cy1, c4), 0);
    vec4 v11 = texelFetch(uIn, ivec3(cx1, cy1, c4), 0);
    return mix(mix(v00, v10, fx), mix(v01, v11, fx), fy);
}

void main() {
    int ox = int(gl_FragCoord.x);
    int oy = int(gl_FragCoord.y);
    o0 = sample_layer(ox, oy, uC4Base);
    o1 = sample_layer(ox, oy, min(uC4Base + 1, uC4 - 1));
    o2 = sample_layer(ox, oy, min(uC4Base + 2, uC4 - 1));
    o3 = sample_layer(ox, oy, min(uC4Base + 3, uC4 - 1));
}
)";

// 7. 通道对齐切片拷贝 MRT4-FP16 (用于 4 通道对齐的 Concat / Split)
static const char* VISION_COPY_MRT4_FS = R"(#version 300 es
precision highp float;
precision highp int;
precision highp sampler2DArray;

uniform sampler2DArray uIn;
uniform int uInC4Off, uMaxC4;

layout(location = 0) out vec4 o0;
layout(location = 1) out vec4 o1;
layout(location = 2) out vec4 o2;
layout(location = 3) out vec4 o3;

void main() {
    int ox = int(gl_FragCoord.x);
    int oy = int(gl_FragCoord.y);
    o0 = texelFetch(uIn, ivec3(ox, oy, min(uInC4Off + 0, uMaxC4 - 1)), 0);
    o1 = texelFetch(uIn, ivec3(ox, oy, min(uInC4Off + 1, uMaxC4 - 1)), 0);
    o2 = texelFetch(uIn, ivec3(ox, oy, min(uInC4Off + 2, uMaxC4 - 1)), 0);
    o3 = texelFetch(uIn, ivec3(ox, oy, min(uInC4Off + 3, uMaxC4 - 1)), 0);
}
)";

