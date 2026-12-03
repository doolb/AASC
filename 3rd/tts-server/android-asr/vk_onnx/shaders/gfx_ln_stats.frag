#version 450
layout(set = 0, binding = 0) uniform sampler2DArray uX; // (D4, T4, 4) RGBA16F

layout(push_constant) uniform PC {
    int D4;
    float invD;
    float eps;
} pc;

layout(location = 0) out vec4 outColor;

void main() {
    int t = int(gl_FragCoord.y);
    int g = t >> 2;
    int l = t & 3;
    float s = 0.0;
    float sq = 0.0;
    for (int d4 = 0; d4 < pc.D4; d4++) {
        vec4 v = texelFetch(uX, ivec3(d4, g, l), 0);
        s += v.x + v.y + v.z + v.w;
        sq += dot(v, v);
    }
    float mean = s * pc.invD;
    float variance = max(sq * pc.invD - mean * mean, 0.0);
    float invStd = inversesqrt(variance + pc.eps);
    outColor = vec4(mean, invStd, 0.0, 0.0);
}
