#version 450
layout(set = 0, binding = 0) uniform sampler2D uScores; // (T, 4*T) R32F

layout(push_constant) uniform PC {
    int T;
} pc;

layout(location = 0) out vec4 outColor;

void main() {
    int y = int(gl_FragCoord.y);
    float rmax = -3.402823466e+38;
    for (int t2 = 0; t2 < pc.T; t2++) {
        rmax = max(rmax, texelFetch(uScores, ivec2(t2, y), 0).r);
    }
    float rsum = 0.0;
    for (int t2 = 0; t2 < pc.T; t2++) {
        rsum += exp(texelFetch(uScores, ivec2(t2, y), 0).r - rmax);
    }
    outColor = vec4(rmax, 1.0 / rsum, 0.0, 0.0);
}
