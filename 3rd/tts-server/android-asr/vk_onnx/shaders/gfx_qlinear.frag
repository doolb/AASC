#version 450
// Native Vulkan Graphics Fragment Shader MRT4 + Full RGBA16F Texture + R8G8B8A8_UNORM Hardware TP Dequant!
// Exact 1:1 native port of our 200ms (778G) / 315ms (835) WebGL2 MRT4+FP16 kernel:
// - ZERO shared memory, ZERO barriers, hardware Adreno 2D binning + on-chip GMEM tile writeback!
// - mediump inner loop (plain += without fma() -> 2x FP16 ALU on Adreno 540 AND Adreno 642L/7xx!).
layout(set = 0, binding = 0) uniform mediump sampler2DArray uA;    // (K4, T4, 4) RGBA16F
layout(set = 0, binding = 1) readonly buffer ParamsBuf { vec4 params[]; };
layout(set = 0, binding = 2) uniform mediump sampler2DArray uRes1; // (N4, T4, 4) RGBA16F
layout(set = 0, binding = 3) uniform mediump sampler2DArray uRes2; // (N4, T4, 4) RGBA16F
layout(set = 1, binding = 0) uniform mediump sampler2D uW;         // exact (N4, K) R8G8B8A8_UNORM

layout(push_constant) uniform PC {
    int K4;
    int bias_off4;
    int flags;      // bit0: relu, bit1: add res1, bit2: add res2
    float scale255;
    float zp_norm;
} pc;

layout(location = 0) out vec4 out0;
layout(location = 1) out vec4 out1;
layout(location = 2) out vec4 out2;
layout(location = 3) out vec4 out3;

vec4 epilogue(vec4 acc, vec4 bias, int n4, int g, int l) {
    vec4 v = acc * pc.scale255 + bias;
    if ((pc.flags & 1) != 0) v = max(v, vec4(0.0));
    if ((pc.flags & 2) != 0) v += texelFetch(uRes1, ivec3(n4, g, l), 0);
    if ((pc.flags & 4) != 0) v += texelFetch(uRes2, ivec3(n4, g, l), 0);
    return v;
}

void main() {
    int n4 = int(gl_FragCoord.x);
    int g = int(gl_FragCoord.y);

    mediump vec4 acc0 = vec4(0.0);
    mediump vec4 acc1 = vec4(0.0);
    mediump vec4 acc2 = vec4(0.0);
    mediump vec4 acc3 = vec4(0.0);
    mediump vec4 zp = vec4(pc.zp_norm);

    for (int k4 = 0; k4 < pc.K4; k4++) {
        int k = k4 << 2;
        mediump vec4 w0 = texelFetch(uW, ivec2(n4, k + 0), 0) - zp;
        mediump vec4 w1 = texelFetch(uW, ivec2(n4, k + 1), 0) - zp;
        mediump vec4 w2 = texelFetch(uW, ivec2(n4, k + 2), 0) - zp;
        mediump vec4 w3 = texelFetch(uW, ivec2(n4, k + 3), 0) - zp;

        mediump vec4 a;
        a = texelFetch(uA, ivec3(k4, g, 0), 0);
        acc0 += a.x * w0 + a.y * w1 + a.z * w2 + a.w * w3;

        a = texelFetch(uA, ivec3(k4, g, 1), 0);
        acc1 += a.x * w0 + a.y * w1 + a.z * w2 + a.w * w3;

        a = texelFetch(uA, ivec3(k4, g, 2), 0);
        acc2 += a.x * w0 + a.y * w1 + a.z * w2 + a.w * w3;

        a = texelFetch(uA, ivec3(k4, g, 3), 0);
        acc3 += a.x * w0 + a.y * w1 + a.z * w2 + a.w * w3;
    }

    vec4 bias = params[pc.bias_off4 + n4];
    out0 = epilogue(vec4(acc0), bias, n4, g, 0);
    out1 = epilogue(vec4(acc1), bias, n4, g, 1);
    out2 = epilogue(vec4(acc2), bias, n4, g, 2);
    out3 = epilogue(vec4(acc3), bias, n4, g, 3);
}
