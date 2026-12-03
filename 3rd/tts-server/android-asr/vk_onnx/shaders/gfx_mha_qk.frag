#version 450
layout(set = 0, binding = 0) uniform sampler2DArray uQkv; // (384, T4, 4) RGBA16F

layout(push_constant) uniform PC {
    int T;
    float scale;
} pc;

layout(location = 0) out vec4 outColor;

void main() {
    int t2 = int(gl_FragCoord.x);
    int y = int(gl_FragCoord.y);
    int h = y / pc.T;
    int t1 = y - h * pc.T;
    int g1 = t1 >> 2;
    int l1 = t1 & 3;
    int g2 = t2 >> 2;
    int l2 = t2 & 3;
    int qOff = h * 32;
    int kOff = 128 + h * 32;

    float acc = 0.0;
    for (int d = 0; d < 32; d += 4) {
        acc += dot(texelFetch(uQkv, ivec3(qOff + d + 0, g1, l1), 0), texelFetch(uQkv, ivec3(kOff + d + 0, g2, l2), 0));
        acc += dot(texelFetch(uQkv, ivec3(qOff + d + 1, g1, l1), 0), texelFetch(uQkv, ivec3(kOff + d + 1, g2, l2), 0));
        acc += dot(texelFetch(uQkv, ivec3(qOff + d + 2, g1, l1), 0), texelFetch(uQkv, ivec3(kOff + d + 2, g2, l2), 0));
        acc += dot(texelFetch(uQkv, ivec3(qOff + d + 3, g1, l1), 0), texelFetch(uQkv, ivec3(kOff + d + 3, g2, l2), 0));
    }
    outColor = vec4(acc * pc.scale, 0.0, 0.0, 0.0);
}
