#version 450
layout(set = 0, binding = 0) uniform sampler2D uScores;   // (T, 4*T) R32F
layout(set = 0, binding = 1) uniform sampler2D uRowStats; // (1, 4*T) RGBA32F
layout(set = 0, binding = 2) uniform sampler2DArray uQkv; // (384, T4, 4) RGBA16F

layout(push_constant) uniform PC {
    int T;
} pc;

layout(location = 0) out vec4 out0;
layout(location = 1) out vec4 out1;
layout(location = 2) out vec4 out2;
layout(location = 3) out vec4 out3;

void main() {
    int c4 = int(gl_FragCoord.x); // 0..127
    int g = int(gl_FragCoord.y);
    int tBase = g << 2;
    int h = c4 >> 5;
    int hBase = h * pc.T;
    int vCol = 256 + c4;

    int sy0 = hBase + min(tBase + 0, pc.T - 1);
    int sy1 = hBase + min(tBase + 1, pc.T - 1);
    int sy2 = hBase + min(tBase + 2, pc.T - 1);
    int sy3 = hBase + min(tBase + 3, pc.T - 1);

    vec2 st0 = texelFetch(uRowStats, ivec2(0, sy0), 0).rg;
    vec2 st1 = texelFetch(uRowStats, ivec2(0, sy1), 0).rg;
    vec2 st2 = texelFetch(uRowStats, ivec2(0, sy2), 0).rg;
    vec2 st3 = texelFetch(uRowStats, ivec2(0, sy3), 0).rg;

    vec4 acc0 = vec4(0.0);
    vec4 acc1 = vec4(0.0);
    vec4 acc2 = vec4(0.0);
    vec4 acc3 = vec4(0.0);

    for (int t2 = 0; t2 < pc.T; t2++) {
        vec4 v = texelFetch(uQkv, ivec3(vCol, t2 >> 2, t2 & 3), 0);
        acc0 += (exp(texelFetch(uScores, ivec2(t2, sy0), 0).r - st0.x) * st0.y) * v;
        acc1 += (exp(texelFetch(uScores, ivec2(t2, sy1), 0).r - st1.x) * st1.y) * v;
        acc2 += (exp(texelFetch(uScores, ivec2(t2, sy2), 0).r - st2.x) * st2.y) * v;
        acc3 += (exp(texelFetch(uScores, ivec2(t2, sy3), 0).r - st3.x) * st3.y) * v;
    }

    out0 = (tBase + 0 < pc.T) ? acc0 : vec4(0.0);
    out1 = (tBase + 1 < pc.T) ? acc1 : vec4(0.0);
    out2 = (tBase + 2 < pc.T) ? acc2 : vec4(0.0);
    out3 = (tBase + 3 < pc.T) ? acc3 : vec4(0.0);
}
