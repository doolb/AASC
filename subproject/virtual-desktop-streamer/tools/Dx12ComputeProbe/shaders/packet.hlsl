// 每切片独占 Capacity 字节临时区，宏块位流连续，不在宏块边界补齐或插入尾位。
#include "cavlc-tables.hlsl"
cbuffer Parameters : register(b0) { uint Count; uint Qp; uint FrameIndex; uint Capacity; uint MbWidth; uint MbHeight; };
StructuredBuffer<int> Coefficients : register(t0);
RWStructuredBuffer<uint> Scratch : register(u0);
RWStructuredBuffer<uint> Meta : register(u1);
RWStructuredBuffer<uint> Packet : register(u2);
// 每宏块固定上界和独占区域，元数据记录精确位长，失败使用零长度。
RWStructuredBuffer<uint> Fragments : register(u3);
RWStructuredBuffer<uint> FragmentBits : register(u4);
static const uint Zigzag[16]={0,1,4,8,5,2,3,6,9,12,13,10,7,11,14,15};
static const uint BlockScan[16]={0,1,4,5,2,3,6,7,8,9,12,13,10,11,14,15};
struct Writer { uint base; uint count; uint word; uint partial; uint bits; uint zeros; uint failed; uint fragment; uint limit; };
void rawByte(inout Writer w,uint value) {
    if (w.count>=w.limit) { w.failed=1; return; }
    w.word |= value << ((w.count%4)*8); ++w.count;
    if (w.count%4==0) {
        if(w.fragment!=0) Fragments[w.base+w.count/4-1]=w.word;
        else Scratch[w.base+w.count/4-1]=w.word;
        w.word=0;
    }
}
void rbspByte(inout Writer w,uint value) {
    if (w.fragment==0 && w.zeros>=2 && value<=3) { rawByte(w,3); w.zeros=0; }
    rawByte(w,value); w.zeros=value==0 ? w.zeros+1 : 0;
}
void put(inout Writer w,uint value,uint count) {
    [loop] while(count>0) {
        uint take=min(8-w.bits,count); count-=take;
        w.partial=(w.partial<<take)|((value>>count)&((1u<<take)-1)); w.bits+=take;
        if(w.bits==8) { rbspByte(w,w.partial); w.bits=0; w.partial=0; }
    }
}
void ue(inout Writer w,uint value) {
    uint code=value+1,n=0,temp=code;
    [loop] while(temp>1) { ++n; temp>>=1; }
    put(w,0,n); put(w,code,n+1);
}
void se(inout Writer w,int value) { ue(w,value<=0 ? uint(-2*value) : uint(2*value-1)); }
int cavlc(inout Writer w,int scan[16],int length,int context) {
    int positions[16],levels[16],total=0;
    [loop] for(int j=0;j<length;++j) if(scan[j]!=0) { positions[total]=j; levels[total]=scan[j]; ++total; }
    int trailing=0;
    [loop] while(trailing<min(3,total)) { if(abs(levels[total-1-trailing])!=1) break; ++trailing; }
    int offset=h264e_g_coeff_token[context<0 ? 17 : context];
    int token=h264e_g_coeff_token[offset+trailing+4*(total-trailing)];
    put(w,offset==230 ? token : token>>4,offset==230 ? 6 : (token&15)+1);
    if(total==0) return 0;
    [loop] for(int j=0;j<trailing;++j) put(w,levels[total-1-j]<0 ? 1 : 0,1);
    int suffix=total>10 && trailing<3 ? 1 : 0;
    [loop] for(int j=total-1-trailing;j>=0;--j) {
        int level=levels[j],magnitude=abs(level);
        if(magnitude>32767) { w.failed=1; return total; }
        int code=2*magnitude-2+(level<0 ? 1 : 0);
        if(j==total-1-trailing && trailing<3) code-=2;
        int prefix=0,size=0,remainder=0;
        [loop] for(;prefix<32;++prefix) {
            size=prefix==14 && suffix==0 ? 4 : (prefix>=15 ? prefix-3 : suffix);
            int base=min(15,prefix)<<suffix;
            if(prefix>=15 && suffix==0) base+=15;
            if(prefix>=16) base+=(1<<(prefix-3))-4096;
            remainder=code-base;
            if(remainder>=0 && remainder<(1<<size)) break;
        }
        if(prefix>=32) { w.failed=1; return total; }
        put(w,0,prefix); put(w,1,1); put(w,remainder,size);
        if(suffix==0) suffix=1;
        if(magnitude>(3<<(suffix-1)) && suffix<6) ++suffix;
    }
    int zeros=positions[total-1]+1-total;
    if(total<length) {
        int code=length==4 ? h264e_g_total_zeros_cr_2x2[h264e_g_total_zeros_cr_2x2[total-1]+zeros] : h264e_g_total_zeros[h264e_g_total_zeros[total-1]+zeros];
        put(w,code>>4,code&15);
    }
    [loop] for(int j=total-1;j>0 && zeros>0;--j) {
        int run=positions[j]-positions[j-1]-1;
        int code=h264e_g_run_before[h264e_g_run_before[zeros-1]+run];
        put(w,code>>4,code&15); zeros-=run;
    }
    return total;
}
// 非零上下文直接读取已经完成变换的邻居系数，切片边界不可用。
int nonzero(uint mb,int plane,int x,int y) {
    uint block=uint(y*(plane<0?4:2)+x),index=block;
    if(plane<0) { [unroll] for(uint k=0;k<16;++k) if(BlockScan[k]==block) index=k; }
    uint start=mb*776+(plane<0?index*16:256+uint(plane)*64+block*16);
    int count=0;
    [loop] for(uint i=plane<0?0:1;i<16;++i) if(Coefficients[start+i]!=0) ++count;
    return count;
}
int contextFor(uint mb,uint first,int plane,int x,int y) {
    int side=plane<0?4:2,a=0,b=0;
    bool left=x>0 || mb%MbWidth>0,top=y>0 || mb-first>=MbWidth;
    if(left) a=nonzero(mb-min(mb,(x==0?1u:0u)),plane,x==0?side-1:x-1,y);
    if(top) b=nonzero(mb-min(mb,(y==0?MbWidth:0u)),plane,x,y==0?side-1:y-1);
    return left && top?(a+b+1)/2:(left?a:b);
}
// 已完成的系数允许各宏块独立推导nC；只把熵编码片段分开，不改变最终slice语法。
[numthreads(32,1,1)]
void encode(uint3 id:SV_DispatchThreadID) {
    uint mb=id.x;if(mb>=MbWidth*MbHeight) return;
    uint perSlice=((MbHeight+15)/16)*MbWidth,first=(mb/perSlice)*perSlice;
    Writer w=(Writer)0;w.base=mb*1024;w.fragment=1;w.limit=4096;
    ue(w,0);put(w,65535,16);ue(w,0);ue(w,0);se(w,0);
    int scan[16];
    [loop] for(int index=0;index<16;++index) {
        int raster=BlockScan[index],x=raster%4,y=raster/4;
        int nc=contextFor(mb,first,-1,x,y);
        [unroll] for(int z=0;z<16;++z) scan[z]=Coefficients[mb*776+index*16+Zigzag[z]];
        cavlc(w,scan,16,nc);
    }
    [loop] for(int plane=0;plane<2;++plane) {
        [unroll] for(int z=0;z<4;++z) scan[z]=Coefficients[mb*776+384+plane*4+z];
        cavlc(w,scan,4,-1);
    }
    [loop] for(int plane=0;plane<2;++plane) {

        [loop] for(int block=0;block<4;++block) {
            int x=block%2,y=block/2,nc=contextFor(mb,first,plane,x,y);
            [unroll] for(int z=1;z<16;++z) scan[z-1]=Coefficients[mb*776+256+plane*64+block*16+Zigzag[z]];
            cavlc(w,scan,15,nc);
        }
    }
    // 最后一个物理字节可补零存储，但FragmentBits不包含这些零位。
    uint length=w.count*8+w.bits;
    if(w.bits>0) rawByte(w,w.partial<<(8-w.bits));
    if(w.count%4!=0 && w.failed==0) Fragments[w.base+w.count/4]=w.word;
    FragmentBits[mb]=w.failed!=0?0:length;
}
// 统一拼接和转义保持跨宏块零字节状态；后续可单独优化组装，不能改变位流。
[numthreads(1,1,1)]
void assemble(uint3 id:SV_DispatchThreadID) {
    uint slice=id.x;if(slice>=Count) return;
    uint perSlice=((MbHeight+15)/16)*MbWidth,first=slice*perSlice,end=min(first+perSlice,MbWidth*MbHeight);
    Writer w=(Writer)0;w.base=slice*(Capacity/4);w.limit=Capacity;
    rawByte(w,0);rawByte(w,0);rawByte(w,0);rawByte(w,1);rawByte(w,0x65);
    ue(w,first);ue(w,7);ue(w,0);put(w,0,4);ue(w,FrameIndex%2);
    put(w,0,1);put(w,0,1);se(w,int(Qp)-26);ue(w,1);
    [loop] for(uint mb=first;mb<end;++mb) {
        uint length=FragmentBits[mb];
        if(length==0 || length>32768) { w.failed=1;break; }
        [loop] for(uint bit=0;bit<length;bit+=32) {
            uint word=Fragments[mb*1024+bit/32];
            uint ordered=((word&255)<<24)|((word&65280)<<8)|((word>>8)&65280)|(word>>24);
            uint take=min(32u,length-bit);
            put(w,ordered>>(32-take),take);
        }
    }
    put(w,1,1);if(w.bits>0) put(w,0,8-w.bits);
    if(w.count%4!=0 && w.failed==0) Scratch[w.base+w.count/4]=w.word;
    Meta[2+slice]=w.failed!=0?0:w.count;
}
// 组内并行前缀和，跨组依赖通过下一次调度建立，不能用组屏障冒充全局同步。
groupshared uint Sums[256];
groupshared uint Failed;
[numthreads(256,1,1)]
void offsets(uint3 id:SV_DispatchThreadID,uint3 group:SV_GroupID,uint lane:SV_GroupIndex) {
    uint groups=(Count+255)/256;
    uint size=Meta[2+min(id.x,Count-1)];
    if(id.x>=Count) size=0;
    Sums[lane]=size;
    if(lane==0) Failed=0;
    GroupMemoryBarrierWithGroupSync();
    if(id.x<Count && (size<5 || size>Capacity)) InterlockedOr(Failed,1);
    [unroll] for(uint step=1;step<256;step*=2) {
        // HLSL 选择表达式可能同时求值两侧；先保证地址合法，避免无符号减法下溢。
        uint prior=Sums[lane-min(lane,step)];
        if(lane<step) prior=0;
        GroupMemoryBarrierWithGroupSync();
        Sums[lane]+=prior;
        GroupMemoryBarrierWithGroupSync();
    }
    if(id.x<Count) Meta[2+Count+id.x]=Sums[lane]-size;
    if(lane==255) { Meta[2+2*Count+group.x]=Sums[255];Meta[2+2*Count+2*groups+group.x]=Failed; }
}
[numthreads(1,1,1)]
void groupOffsets(uint3 id:SV_DispatchThreadID) {
    uint groups=(Count+255)/256,total=0,failed=0;
    [loop] for(uint g=0;g<groups;++g) {
        Meta[2+2*Count+groups+g]=total;
        total+=Meta[2+2*Count+g]; failed|=Meta[2+2*Count+2*groups+g];
    }
    Meta[0]=total;Meta[1]=failed;
}
uint scratchByte(uint mb,uint index) { return (Scratch[mb*(Capacity/4)+index/4]>>((index%4)*8))&255; }
[numthreads(64,1,1)]
void compact(uint3 group:SV_GroupID,uint lane:SV_GroupIndex) {
    uint mb=group.x; if(mb>=Count || Meta[1]!=0) return;
    uint start=Meta[2+Count+mb]+Meta[2+2*Count+(Count+255)/256+mb/256],end=start+Meta[2+mb],total=Meta[0];
    // 一个输出字只由其首字节所属切片写；跨界字节从下一切片读取。
    [loop] for(uint word=(start+3)/4+lane;word<(end+3)/4;word+=64) {
        uint value=0;
        [unroll] for(uint b=0;b<4;++b) {
            uint pos=word*4+b;
            if(pos<total) {
                // 先选择标量地址，再执行唯一一次读取，最后一片不触碰 Count。
                uint sourceMb=min(mb+(pos>=end ? 1u : 0u),Count-1);
                uint sourceStart=pos<end ? start : end;
                value|=scratchByte(sourceMb,pos-sourceStart)<<(b*8);
            }
        }
        Packet[word]=value;
    }
}
