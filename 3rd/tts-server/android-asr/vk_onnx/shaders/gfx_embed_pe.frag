#version 450
layout(set = 0, binding = 0) uniform sampler2D uXin; // (140, T_raw) RGBA32F
layout(set = 0, binding = 1) readonly buffer ParamsBuf { vec4 params[]; };

layout(push_constant) uniform PC {
    int T;
    int lang_id;
    int text_norm_id;
    int embed_off4;
} pc;

layout(location = 0) out vec4 out0;
layout(location = 1) out vec4 out1;
layout(location = 2) out vec4 out2;
layout(location = 3) out vec4 out3;

vec4 compute_row(int d4, int t) {
    if (t >= pc.T) return vec4(0.0);
    vec4 v;
    if (t == 0) v = params[pc.embed_off4 + pc.lang_id * 140 + d4];
    else if (t == 1) v = params[pc.embed_off4 + 1 * 140 + d4];
    else if (t == 2) v = params[pc.embed_off4 + 2 * 140 + d4];
    else if (t == 3) v = params[pc.embed_off4 + pc.text_norm_id * 140 + d4];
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
    out0 = compute_row(d4, tBase + 0);
    out1 = compute_row(d4, tBase + 1);
    out2 = compute_row(d4, tBase + 2);
    out3 = compute_row(d4, tBase + 3);
}
