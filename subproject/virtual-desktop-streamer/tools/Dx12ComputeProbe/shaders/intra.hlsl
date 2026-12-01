#include "intra-core.h"
cbuffer Parameters : register(b0) { uint Width; uint Height; uint PixelCount; uint Qp; };
StructuredBuffer<int> Planes : register(t0);
RWStructuredBuffer<int> Encoded : register(u0);
// 一线程一宏块，避免跨线程/跨宏块预测依赖；内核输出量化系数和完整重建。
[numthreads(32,1,1)]
void main(uint3 id : SV_DispatchThreadID) {
    uint mw=(Width+15)/16,mh=(Height+15)/16;
    if (id.x>=mw*mh) return;
    uint mx=id.x%mw,my=id.x/mw;
    int source[384],encodedBlock[776];
    [loop] for (uint plane=0;plane<3;++plane) {
        uint side=plane==0 ? 16 : 8,w=plane==0 ? Width : Width/2,h=plane==0 ? Height : Height/2;
        uint srcOffset=plane==0 ? 0 : PixelCount+(plane-1)*PixelCount/4;
        uint dstOffset=plane==0 ? 0 : 256+(plane-1)*64;
        [loop] for (uint i=0;i<side*side;++i)
            source[dstOffset+i]=Planes[srcOffset+min(my*side+i/side,h-1)*w+min(mx*side+i%side,w-1)];
    }
    intraMacroblock(source,int(Qp),encodedBlock);
    [loop] for (uint i=0;i<776;++i) Encoded[id.x*776+i]=encodedBlock[i];
}
