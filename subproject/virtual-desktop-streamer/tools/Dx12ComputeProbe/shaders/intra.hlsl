#include "intra-core.h"
#include "intra-parallel.h"
cbuffer Parameters : register(b0) { uint Width; uint Height; uint PixelCount; uint Qp; };
StructuredBuffer<int> Planes : register(t0);
RWStructuredBuffer<int> Encoded : register(u0);
// 组内64个lane协作一个宏块；不同slice独立，组内按重建依赖顺序推进。
[numthreads(64,1,1)]
void main(uint3 group:SV_GroupID,uint lane:SV_GroupIndex) {
    uint mw=(Width+15)/16,mh=(Height+15)/16,rows=(mh+15)/16;
    uint first=group.x*rows*mw,end=min((group.x+1)*rows*mw,mw*mh);
    [loop] for(uint mb=first;mb<end;++mb) {
        uint mx=mb%mw,my=mb/mw;
        [loop] for(uint i=lane;i<776;i+=64) OutputData[i]=0;
        [loop] for(uint i=lane;i<384;i+=64) {
            uint plane=i<256?0:1+(i-256)/64,offset=plane==0?0:256+(plane-1)*64;
            uint side=plane==0?16:8,w=plane==0?Width:Width/2,h=plane==0?Height:Height/2;
            uint srcOffset=plane==0?0:PixelCount+(plane-1)*PixelCount/4,index=i-offset;
            Source[i]=Planes[srcOffset+min(my*side+index/side,h-1)*w+min(mx*side+index%side,w-1)];
        }
        Edges[lane]=128;
        uint edge=lane%32,plane=edge<16?0:1+(edge-16)/8;
        uint side=plane==0?16:8,offset=plane==0?0:256+(plane-1)*64,k=edge-(plane==0?0:16+(plane-1)*8);
        bool left=mx>0,top=mb-first>=mw;
        // 先饱和地址，避免编译器推测执行不可用邻居时越界。
        uint lm=mb-min(mb,1u),tm=mb-min(mb,mw);
        if(lane<32 && left) Edges[lane]=Encoded[lm*776+392+offset+k*side+side-1];
        if(lane>=32 && top) Edges[lane]=Encoded[tm*776+392+offset+(side-1)*side+k];
        GroupMemoryBarrierWithGroupSync();
        macroblockCooperative(lane,int(Qp),(left?1:0)|(top?2:0));
        [loop] for(uint i=lane;i<776;i+=64) Encoded[mb*776+i]=OutputData[i];
        // 邻居读取发生在下一宏块，需同时保证UAV可见性和组内所有写者完成。
        DeviceMemoryBarrierWithGroupSync();
    }
}
