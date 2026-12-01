ByteAddressBuffer Bitstream : register(t0);
StructuredBuffer<uint2> Slices : register(t1);
RWStructuredBuffer<uint> Pixels : register(u0);
RWStructuredBuffer<uint> Status : register(u1);
RWByteAddressBuffer Packed : register(u2);
cbuffer Parameters : register(b0) { uint Width; uint Height; uint Count; uint Unused; };
#include "cavlc-tables.hlsl"
#include "intra-core.h"
#include "decode-core.h"
[numthreads(32,1,1)]
void main(uint3 id : SV_DispatchThreadID) {
    uint mb=id.x;
    if(mb>=Count) return;
    Reader reader; reader.bit=Slices[mb].x*8; reader.end=reader.bit+Slices[mb].y*8; reader.failed=0;
    int decoded[384]; decodeMacroblock(reader,mb,decoded); Status[mb]=reader.failed;
    uint mx=mb%((Width+15)/16),my=mb/((Width+15)/16);
    [loop] for(uint plane=0;plane<3;++plane) {
        uint side=plane==0?16:8,w=plane==0?Width:Width/2,h=plane==0?Height:Height/2;
        uint base=plane==0?0:Width*Height+(plane-1)*Width*Height/4;
        uint source=plane==0?0:256+(plane-1)*64;
        [loop] for(uint y=0;y<side;++y) [loop] for(uint x=0;x<side;++x) {
            if(mx*side+x<w && my*side+y<h) Pixels[base+(my*side+y)*w+mx*side+x]=decoded[source+y*side+x];
        }
    }
}
[numthreads(64,1,1)]
void pack(uint3 id : SV_DispatchThreadID) {
    uint total=Width*Height*3/2,word=id.x;
    if(word*4>=total) return;
    uint value=0;
    [unroll] for(uint k=0;k<4;++k) {
        uint index=word*4+k;
        if(index>=total) continue;
        uint source=index;
        if(index>=Width*Height) {
            uint chroma=index-Width*Height;
            source=Width*Height+(chroma%2)*Width*Height/4+chroma/2;
        }
        value|=(Pixels[source]&255)<<(k*8);
    }
    Packed.Store(word*4,value);
}
