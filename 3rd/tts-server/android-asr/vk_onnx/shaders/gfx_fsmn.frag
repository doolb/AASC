#version 450
layout(set = 0, binding = 0) uniform sampler2DArray uQkv; // (384, T4, 4) RGBA16F
layout(set = 0, binding = 1) readonly buffer ParamsBuf { vec4 params[]; };

layout(push_constant) uniform PC {
    int T;
    int fsmn_off4;
} pc;

layout(location = 0) out vec4 out0;
layout(location = 1) out vec4 out1;
layout(location = 2) out vec4 out2;
layout(location = 3) out vec4 out3;

void main() {
    int c4 = int(gl_FragCoord.x);
    int g = int(gl_FragCoord.y);
    int tBase = g << 2;
    int vCol = 256 + c4;

    vec4 acc0 = (tBase + 0 < pc.T) ? texelFetch(uQkv, ivec3(vCol, g, 0), 0) : vec4(0.0);
    vec4 acc1 = (tBase + 1 < pc.T) ? texelFetch(uQkv, ivec3(vCol, g, 1), 0) : vec4(0.0);
    vec4 acc2 = (tBase + 2 < pc.T) ? texelFetch(uQkv, ivec3(vCol, g, 2), 0) : vec4(0.0);
    vec4 acc3 = (tBase + 3 < pc.T) ? texelFetch(uQkv, ivec3(vCol, g, 3), 0) : vec4(0.0);

    for (int k = 0; k < 11; k++) {
        vec4 w = params[pc.fsmn_off4 + k * 128 + c4];
        int tt0 = tBase + 0 + k - 5;
        int tt1 = tt0 + 1;
        int tt2 = tt0 + 2;
        int tt3 = tt0 + 3;
        if (tt0 >= 0 && tt0 < pc.T) acc0 += texelFetch(uQkv, ivec3(vCol, tt0 >> 2, tt0 & 3), 0) * w;
        if (tt1 >= 0 && tt1 < pc.T) acc1 += texelFetch(uQkv, ivec3(vCol, tt1 >> 2, tt1 & 3), 0) * w;
        if (tt2 >= 0 && tt2 < pc.T) acc2 += texelFetch(uQkv, ivec3(vCol, tt2 >> 2, tt2 & 3), 0) * w;
        if (tt3 >= 0 && tt3 < pc.T) acc3 += texelFetch(uQkv, ivec3(vCol, tt3 >> 2, tt3 & 3), 0) * w;
    }

    out0 = (tBase + 0 < pc.T) ? acc0 : vec4(0.0);
    out1 = (tBase + 1 < pc.T) ? acc1 : vec4(0.0);
    out2 = (tBase + 2 < pc.T) ? acc2 : vec4(0.0);
    out3 = (tBase + 3 < pc.T) ? acc3 : vec4(0.0);
}
