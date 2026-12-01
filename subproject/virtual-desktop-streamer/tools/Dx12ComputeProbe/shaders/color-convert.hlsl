// 输入是小端BGRA字。一个线程处理一个2×2方块，独占四个Y及一对UV，避免写入竞争。
cbuffer Parameters : register(b0) { uint Width; uint Height; uint PixelCount; uint BlockCount; };
StructuredBuffer<uint> Pixels : register(t0);
RWStructuredBuffer<int> Planes : register(u0);

int3 ReadRgb(uint index) {
    uint pixel = Pixels[index];
    return int3((pixel >> 16) & 255, (pixel >> 8) & 255, pixel & 255);
}
[numthreads(8, 8, 1)]
void main(uint3 id : SV_DispatchThreadID) {
    uint2 origin = id.xy * 2;
    if (origin.x >= Width || origin.y >= Height) return;
    int3 sum = int3(0, 0, 0);
    [unroll] for (uint dy = 0; dy < 2; ++dy) [unroll] for (uint dx = 0; dx < 2; ++dx) {
        uint index = (origin.y + dy) * Width + origin.x + dx;
        int3 rgb = ReadRgb(index);
        int weighted = 11966 * rgb.x + 40254 * rgb.y + 4064 * rgb.z;
        Planes[index] = clamp(((weighted + 32768) >> 16) + 16, 16, 235);
        sum += rgb;
    }
    // 对四个RGB先求和再一次舍入，负值使用有符号算术右移，即向下取整。
    int u = -6596 * sum.x - 22189 * sum.y + 28785 * sum.z;
    int v = 28785 * sum.x - 26145 * sum.y - 2640 * sum.z;
    uint chroma = id.y * (Width / 2) + id.x;
    Planes[PixelCount + chroma] = clamp(((u + 131072) >> 18) + 128, 16, 240);
    Planes[PixelCount + PixelCount / 4 + chroma] = clamp(((v + 131072) >> 18) + 128, 16, 240);
}
