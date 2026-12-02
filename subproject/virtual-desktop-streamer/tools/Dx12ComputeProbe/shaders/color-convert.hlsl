// 输入是小端BGRA字。一个线程处理一个2×2方块，独占四个Y及一对UV，避免写入竞争。
cbuffer Parameters : register(b0) { uint Width; uint Height; uint PixelCount; uint BlockCount; };
#ifdef SHARED_TEXTURE
Texture2D<float4> Pixels : register(t0);
#else
StructuredBuffer<uint> Pixels : register(t0);
#endif
RWStructuredBuffer<int> Planes : register(u0);

#ifdef SHARED_TEXTURE
// Q8像素中心坐标，先商后余数避免大纹理乘法溢出；负坐标夹到边缘。
uint SamplePosition(uint pixel,uint sourceSize,uint targetSize) {
    uint numerator=(2*pixel+1)*sourceSize;
    int value=int((numerator/targetSize)*128+((numerator%targetSize)*128)/targetSize)-128;
    return uint(clamp(value,0,int((sourceSize-1)*256)));
}
int3 SourceRgb(uint2 p,uint2 logicalSize) {
    uint2 source=p;
    // 第四个常量在颜色阶段表示逆旋转方向，所有坐标均属于原始纹理。
    if(BlockCount==1) source=uint2(p.y,logicalSize.x-1-p.x);
    if(BlockCount==2) source=logicalSize-1-p;
    if(BlockCount==3) source=uint2(logicalSize.y-1-p.y,p.x);
    return int3(floor(saturate(Pixels.Load(int3(source,0)).rgb)*255.0+0.5));
}
#endif
int3 ReadRgb(uint index) {
#ifdef SHARED_TEXTURE
    uint tw,th;Pixels.GetDimensions(tw,th);
    uint2 logicalSize=(BlockCount&1)?uint2(th,tw):uint2(tw,th);
    uint2 p=uint2(index%Width,index/Width);
    // 未缩放路径保留原始整数读取，旧固定QP输出逐字节兼容。
    if(all(logicalSize==uint2(Width,Height)))return SourceRgb(p,logicalSize);
    uint2 position=uint2(SamplePosition(p.x,logicalSize.x,Width),SamplePosition(p.y,logicalSize.y,Height));
    uint2 a=position>>8,b=min(a+1,logicalSize-1),weight=position&255;
    int wx=int(weight.x),wy=int(weight.y);
    int3 top=SourceRgb(a,logicalSize)*(256-wx)+SourceRgb(uint2(b.x,a.y),logicalSize)*wx;
    int3 bottom=SourceRgb(uint2(a.x,b.y),logicalSize)*(256-wx)+SourceRgb(b,logicalSize)*wx;
    return (top*(256-wy)+bottom*wy+32768)>>16;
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
