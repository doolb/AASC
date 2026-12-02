ByteAddressBuffer Bitstream : register(t0);
StructuredBuffer<uint> Slices : register(t1);
RWStructuredBuffer<int> Pixels : register(u0);
RWStructuredBuffer<uint> Status : register(u1);
RWByteAddressBuffer Packed : register(u2);
RWStructuredBuffer<int> Work : register(u3);
RWStructuredBuffer<uint> States : register(u4);
cbuffer Parameters : register(b0) { uint Width; uint Height; uint Count; uint Step; };
#include "cavlc-tables.hlsl"
#include "intra-core.h"
#include "decode-core.h"
#include "picture-core.h"
#include "decode-settings.h"
#include "deblock.h"
// 每次处理有界数量宏块；长单切片的算术状态跨调度保存，避免无界GPU任务触发TDR。
[numthreads(1,1,1)]
void main(uint3 id : SV_DispatchThreadID) {
    uint slice=id.x;
    if(slice>=Count) return;
    uint base=slice*16,state=slice*480,first=Slices[base+2],end=Slices[base+3];
    uint begin=first+Step*DECODE_MB_CHUNK;
    if(begin>=end) return;
    if(Step>0 && Status[slice]!=0) return;
    Picture p=(Picture)0;p.mw=(Width+15)/16;p.mh=(Height+15)/16;p.first=first;
    Entropy e=(Entropy)0;e.r.end=(Slices[base]+Slices[base+1])*8;e.cabac=int(Slices[base+6]);
    if(Step==0) {
        e.r.bit=Slices[base+4];e.qp=int(Slices[base+5]);entropyStart(e);
    } else {
        e.r.bit=States[state];e.range=int(States[state+1]);e.offset=int(States[state+2]);
        e.qp=int(States[state+3]);e.delta=int(States[state+4]);
        if(e.cabac) [loop] for(uint i=0;i<460;++i) contextSet(e,int(i),int(States[state+8+i]));
    }
    [loop] for(uint mb=begin;mb<min(begin+DECODE_MB_CHUNK,end) && !e.r.failed;++mb) {
        p.mb=mb;decodePictureMb(e,p,int(Slices[base+10]));
        workSet(p,mb,48,int(Slices[base+7]));workSet(p,mb,49,int(Slices[base+8]));workSet(p,mb,50,int(Slices[base+9]));
        if(e.cabac && !e.r.failed) {
            int ended=terminate(e);if((ended!=0)!=(mb+1==end)) e.r.failed=1;
        }
        // 同一线程按程序顺序读取自身写入；跨调度可见性由命令列表 UAV 屏障保证。
    }
    if(begin+DECODE_MB_CHUNK>=end && !e.r.failed) endSlice(e);
    Status[slice]=e.r.failed?1:0;
    States[state]=e.r.bit;States[state+1]=uint(e.range);States[state+2]=uint(e.offset);
    States[state+3]=uint(e.qp);States[state+4]=uint(e.delta);
    if(e.cabac) [loop] for(uint i=0;i<460;++i) States[state+8+i]=uint(contextAt(e,int(i)));
}
[numthreads(1,1,1)]
void filter(uint3 id : SV_DispatchThreadID) {
    Picture p=(Picture)0;p.mw=(Width+15)/16;p.mh=(Height+15)/16;
    [loop] for(uint mb=Step*DECODE_FILTER_CHUNK;mb<min((Step+1)*DECODE_FILTER_CHUNK,p.mw*p.mh);++mb) {
        p.mb=mb;deblockMb(p);
    }
}
[numthreads(64,1,1)]
void pack(uint3 id : SV_DispatchThreadID) {
    uint total=Width*Height*3/2,word=id.x;
    if(word*4>=total) return;
    Picture p=(Picture)0;p.mw=(Width+15)/16;p.mh=(Height+15)/16;
    uint value=0;
    [unroll] for(uint k=0;k<4;++k) {
        uint index=word*4+k;
        if(index>=total) continue;
        uint plane=0,x=index%Width,y=index/Width;
        if(index>=Width*Height) {
            uint chroma=index-Width*Height;
            plane=1+chroma%2;x=(chroma/2)%(Width/2);y=(chroma/2)/(Width/2);
        }
        value|=(uint(pixelAt(p,pixelIndex(p,int(plane),int(x),int(y))))&255)<<(k*8);
    }
    Packed.Store(word*4,value);
}
