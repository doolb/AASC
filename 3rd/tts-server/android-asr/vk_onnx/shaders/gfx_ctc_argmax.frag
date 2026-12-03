#version 450
layout(set = 0, binding = 0) uniform sampler2DArray uLogits; // (N4, T4, 4) RGBA16F

layout(push_constant) uniform PC {
    int N4;
    int vocab_size;
} pc;

layout(location = 0) out vec4 outColor;

void main() {
    int t = int(gl_FragCoord.y);
    int g = t >> 2;
    int l = t & 3;
    int bestId = 0;
    float bestVal = -3.402823466e+38;
    for (int x = 0; x < pc.N4; x++) {
        vec4 v = texelFetch(uLogits, ivec3(x, g, l), 0);
        int base = x << 2;
        if (base < pc.vocab_size && v.x > bestVal) { bestVal = v.x; bestId = base; }
        if (base + 1 < pc.vocab_size && v.y > bestVal) { bestVal = v.y; bestId = base + 1; }
        if (base + 2 < pc.vocab_size && v.z > bestVal) { bestVal = v.z; bestId = base + 2; }
        if (base + 3 < pc.vocab_size && v.w > bestVal) { bestVal = v.w; bestId = base + 3; }
    }
    outColor = vec4(float(bestId & 255), float(bestId >> 8), bestVal, 0.0);
}
