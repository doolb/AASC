#version 450
layout(set = 0, binding = 0) uniform sampler2DArray uX; // (D4, T4, 4) RGBA16F
layout(set = 0, binding = 1) uniform sampler2D uStats;  // (1, T) RGBA32F
layout(set = 0, binding = 2) readonly buffer ParamsBuf { vec4 params[]; };

layout(push_constant) uniform PC {
    int T;
    int gamma_off4;
    int beta_off4;
} pc;

layout(location = 0) out vec4 out0;
layout(location = 1) out vec4 out1;
layout(location = 2) out vec4 out2;
layout(location = 3) out vec4 out3;

vec4 apply_row(int d4, int g, int l, int t, vec4 gm, vec4 bt) {
    if (t >= pc.T) return vec4(0.0);
    vec2 st = texelFetch(uStats, ivec2(0, t), 0).rg;
    vec4 x = texelFetch(uX, ivec3(d4, g, l), 0);
    return (x - st.x) * st.y * gm + bt;
}

void main() {
    int d4 = int(gl_FragCoord.x);
    int g = int(gl_FragCoord.y);
    int tBase = g << 2;
    vec4 gm = params[pc.gamma_off4 + d4];
    vec4 bt = params[pc.beta_off4 + d4];
    out0 = apply_row(d4, g, 0, tBase + 0, gm, bt);
    out1 = apply_row(d4, g, 1, tBase + 1, gm, bt);
    out2 = apply_row(d4, g, 2, tBase + 2, gm, bt);
    out3 = apply_row(d4, g, 3, tBase + 3, gm, bt);
}
