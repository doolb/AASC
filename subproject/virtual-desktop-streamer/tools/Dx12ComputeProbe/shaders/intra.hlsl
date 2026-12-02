#include "intra-core.h"
cbuffer Parameters : register(b0) { uint Width; uint Height; uint PixelCount; uint Qp; };
StructuredBuffer<int> Planes : register(t0);
RWStructuredBuffer<int> Encoded : register(u0);
// 一线程负责一个独立水平条带，按光栅顺序维护同切片重建依赖。
// 不跨线程读取邻居，也不通过忙等模拟全局同步。
[numthreads(1,1,1)]
void main(uint3 id : SV_DispatchThreadID) {
    uint mw=(Width+15)/16,mh=(Height+15)/16;
    uint rows=(mh+15)/16,first=id.x*rows*mw,end=min((id.x+1)*rows*mw,mw*mh);
    if(first>=mw*mh) return;
    [loop] for(uint mb=first;mb<end;++mb) {
    uint mx=mb%mw,my=mb/mw;
    int source[384],encodedBlock[776];
    [loop] for (uint plane=0;plane<3;++plane) {
        uint side=plane==0 ? 16 : 8,w=plane==0 ? Width : Width/2,h=plane==0 ? Height : Height/2;
        uint srcOffset=plane==0 ? 0 : PixelCount+(plane-1)*PixelCount/4;
        uint dstOffset=plane==0 ? 0 : 256+(plane-1)*64;
        [loop] for (uint i=0;i<side*side;++i)
            source[dstOffset+i]=Planes[srcOffset+min(my*side+i/side,h-1)*w+min(mx*side+i%side,w-1)];
    }
    int edges[64];
    [unroll] for(uint e=0;e<64;++e) edges[e]=128;
    bool left=mx>0,top=mb-first>=mw;
    [loop] for(uint plane=0;plane<3;++plane) {
        uint side=plane==0?16:8,offset=plane==0?0:256+(plane-1)*64;
        uint edge=plane==0?0:16+(plane-1)*8;
        // 地址先饱和，HLSL 即使推测执行未选中的读取也保持在缓冲范围内。
        uint lm=mb-min(mb,1u),tm=mb-min(mb,mw);
        [loop] for(uint k=0;k<side;++k) {
            if(left) edges[edge+k]=Encoded[lm*776+392+offset+k*side+side-1];
            if(top) edges[32+edge+k]=Encoded[tm*776+392+offset+(side-1)*side+k];
        }
    }
    intraMacroblockEdges(source,int(Qp),edges,(left?1:0)|(top?2:0),encodedBlock);
    [loop] for (uint i=0;i<776;++i) Encoded[mb*776+i]=encodedBlock[i];
    DeviceMemoryBarrier();
    }
}
