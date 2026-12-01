// 输入是小端BGRA字。一个线程处理一个2×2方块，独占四个Y及一对UV，避免写入竞争。
cbuffer Parameters : register(b0) { uint Width; uint Height; uint PixelCount; uint BlockCount; };
#ifdef SHARED_TEXTURE
Texture2D<float4> Pixels : register(t0);
#else
StructuredBuffer<uint> Pixels : register(t0);
#endif
RWStructuredBuffer<int> Planes : register(u0);

int3 ReadRgb(uint index) {
#ifdef SHARED_TEXTURE
    // BGRA格式SRV返回语义上的RGBA，UNORM值乘255并四舍五入恢复原始8位样本。
    uint x=index%Width,y=index/Width;
    // 第四个常量在颜色阶段表示逆映射方向，后续变换阶段恢复为块数。
    uint2 source=uint2(x,y);
    if(BlockCount==1) source=uint2(y,Width-1-x);
    if(BlockCount==2) source=uint2(Width-1-x,Height-1-y);
    if(BlockCount==3) source=uint2(Height-1-y,x);
    float3 rgb = Pixels.Load(int3(source, 0)).rgb;
    return int3(floor(saturate(rgb) * 255.0 + 0.5));
#else
    uint pixel = Pixels[index];
    return int3((pixel >> 16) & 255, (pixel >> 8) & 255, pixel & 255);
#endif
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
