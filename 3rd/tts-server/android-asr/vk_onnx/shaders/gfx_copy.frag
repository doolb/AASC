#version 450
layout(set = 0, binding = 0) uniform sampler2DArray uSrc;

layout(location = 0) out vec4 out0;
layout(location = 1) out vec4 out1;
layout(location = 2) out vec4 out2;
layout(location = 3) out vec4 out3;

void main() {
    ivec2 p = ivec2(gl_FragCoord.xy);
    out0 = texelFetch(uSrc, ivec3(p, 0), 0);
    out1 = texelFetch(uSrc, ivec3(p, 1), 0);
    out2 = texelFetch(uSrc, ivec3(p, 2), 0);
    out3 = texelFetch(uSrc, ivec3(p, 3), 0);
}
