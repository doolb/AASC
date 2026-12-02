// 受限H264解码器：独立宏块IDR slice、I4x4 DC、CAVLC、禁用去块。
// C++执行同一语法用于错误边界测试，正确性最终以独立标准解码器为准。
#ifdef __cplusplus
#define DEC_INLINE inline
#define DEC_REF(T,N) T& N
#define DEC_ARRAY(N,S) int (&N)[S]
#define DEC_OUT(N,S) int (&N)[S]
#define DEC_LOOP
using uint=unsigned;
struct Reader { const unsigned char* data; uint bit,end; int failed; };
inline uint byteAt(Reader& r,uint index) { return r.data[index]; }
#else
#define DEC_INLINE
#define DEC_REF(T,N) inout T N
#define DEC_ARRAY(N,S) inout int N[S]
#define DEC_OUT(N,S) out int N[S]
#define DEC_LOOP [loop]
struct Reader { uint bit,end; int failed; };
uint byteAt(inout Reader r,uint index) { return (Bitstream.Load(index&~3u)>>((index&3u)*8))&255u; }
#endif
DEC_INLINE uint bits(DEC_REF(Reader,r),uint count) {
    if(count>24 || r.bit>r.end || count>r.end-r.bit) { r.failed=1; return 0; }
    if(count==0) return 0;
    uint first=r.bit/8,span=r.bit%8+count,bytes=(span+7)/8,value=0;
    // 最多四次字节读取代替逐位循环；不读取 RBSP 边界以外的填充内存。
    DEC_LOOP for(uint i=0;i<bytes;++i) value=(value<<8)|byteAt(r,first+i);
    r.bit+=count;
    return (value>>(bytes*8-span))&((1u<<count)-1);
}
DEC_INLINE uint peek(DEC_REF(Reader,r),uint count) {
    // HLSL的&&不能作为有副作用读取的边界保护；试探不匹配的长码字不得污染失败状态。
    if(count>24 || r.bit>r.end || count>r.end-r.bit) return 0;
    uint previous=r.bit; uint result=bits(r,count); r.bit=previous; return result;
}
DEC_INLINE uint ue(DEC_REF(Reader,r)) {
    uint leading=0;
    DEC_LOOP for(;leading<24 && !r.failed;++leading) { if(bits(r,1)) break; }
    if(leading>=24 || r.failed) { r.failed=1; return 0; }
    return ((1u<<leading)-1)+bits(r,leading);
}
DEC_INLINE int se(DEC_REF(Reader,r)) { uint code=ue(r); return (code&1)?int((code+1)/2):-int(code/2); }
DEC_INLINE int readCoefficients(DEC_REF(Reader,r),int length,int nc,DEC_OUT(scan,16)) {
    for(int i=0;i<16;++i) scan[i]=0;
    int offset=h264e_g_coeff_token[nc<0?17:nc],total=-1,trailing=0;
    uint lookBits=r.bit<=r.end?(r.end-r.bit<16?r.end-r.bit:16):0;
    uint look=peek(r,lookBits);
    // 码表按 (TotalCoeff-TrailingOnes)*4+TrailingOnes 存储，直接扫描表项。
    // 单层有界循环避免 FXC 将嵌套 VLC 搜索错误地强制展开。
    DEC_LOOP for(int candidate=0;candidate<68;++candidate) {
        int t=candidate%4,n=candidate/4+t;
        if(n>length) continue;
        int token=h264e_g_coeff_token[offset+candidate];
        uint size=offset==230?6:(token&15)+1;
        uint value=offset==230?token:token>>4;
        if(size<=lookBits && (look>>(lookBits-(size<lookBits?size:lookBits)))==value) { bits(r,size);total=n;trailing=t;break; }
    }
    if(total<0) { r.failed=1; return 0; }
    if(total==0) return 0;
    int levels[16],runs[16];
    for(int i=0;i<16;++i) { levels[i]=0; runs[i]=0; }
    for(int i=0;i<trailing;++i) levels[i]=bits(r,1)?-1:1;
    int suffix=total>10 && trailing<3?1:0;
    for(int i=trailing;i<total;++i) {
        int prefix=0;
        for(;prefix<25 && !r.failed;++prefix) { if(bits(r,1)) break; }
        if(prefix>=25 || r.failed) { r.failed=1; return 0; }
        int size=prefix==14 && suffix==0?4:(prefix>=15?prefix-3:suffix);
        int code=(prefix<15?prefix:15)<<suffix;
        code+=int(bits(r,uint(size)));
        if(prefix>=15 && suffix==0) code+=15;
        if(prefix>=16) code+=(1<<(prefix-3))-4096;
        if(i==trailing && trailing<3) code+=2;
        int level=(code&1)?-(code+1)/2:(code+2)/2;
        if(coreAbs(level)>32767) { r.failed=1; return 0; }
        levels[i]=level;
        if(suffix==0) suffix=1;
        if(coreAbs(level)>(3<<(suffix-1)) && suffix<6) ++suffix;
    }
    int zeros=0;
    if(total<length) {
        bool found=false;
        lookBits=r.bit<=r.end?(r.end-r.bit<16?r.end-r.bit:16):0;look=peek(r,lookBits);
        for(int z=0;z<=length-total;++z) {
            int entry=length==4?h264e_g_total_zeros_cr_2x2[h264e_g_total_zeros_cr_2x2[total-1]+z]:h264e_g_total_zeros[h264e_g_total_zeros[total-1]+z];
            uint size=entry&15;
            if(size && size<=lookBits && (look>>(lookBits-(size<lookBits?size:lookBits)))==uint(entry>>4)) { bits(r,size); zeros=z; found=true; break; }
        }
        if(!found) { r.failed=1; return 0; }
    }
    int remaining=zeros;
    for(int i=0;i<total-1 && remaining>0;++i) {
        bool found=false;
        lookBits=r.bit<=r.end?(r.end-r.bit<16?r.end-r.bit:16):0;look=peek(r,lookBits);
        for(int run=0;run<=remaining;++run) {
            int entry=h264e_g_run_before[h264e_g_run_before[remaining-1]+run];
            uint size=entry&15;
            if(size && size<=lookBits && (look>>(lookBits-(size<lookBits?size:lookBits)))==uint(entry>>4)) { bits(r,size); runs[i]=run; remaining-=run; found=true; break; }
        }
        if(!found) { r.failed=1; return 0; }
    }
    runs[total-1]=remaining;
    int position=-1;
    for(int i=total-1;i>=0;--i) { position+=runs[i]+1; if(position>=length) { r.failed=1; return 0; } scan[position]=levels[i]; }
    return total;
}
static const int CoefficientScan[16]={0,1,4,8,5,2,3,6,9,12,13,10,7,11,14,15};
DEC_INLINE void decodeMacroblock(DEC_REF(Reader,r),uint mb,DEC_ARRAY(outputPixels,384)) {
    DEC_LOOP for(int i=0;i<384;++i) outputPixels[i]=0;
    if(ue(r)!=mb || ue(r)!=7 || ue(r)!=0 || bits(r,4)!=0 || ue(r)>1 || bits(r,2)!=0) { r.failed=1; return; }
    int qp=26+se(r);
    if(qp<0 || qp>51 || ue(r)!=1 || ue(r)!=0 || bits(r,16)!=65535 || ue(r)!=0 || ue(r)!=0 || se(r)!=0) { r.failed=1; return; }
    int counts[16],scan[16],v[16];
    DEC_LOOP for(int i=0;i<16;++i) counts[i]=0;
    DEC_LOOP for(int block=0;block<16 && !r.failed;++block) {
        int raster=IntraScan[block],x=raster%4,y=raster/4;
        int left=(raster+15)%16,top=(raster+12)%16;
        int nc=x>0 && y>0?(counts[left]+counts[top]+1)/2:(x>0?counts[left]:(y>0?counts[top]:0));
        counts[raster]=readCoefficients(r,16,nc,scan);
        DEC_LOOP for(int i=0;i<16;++i) {
            int at=CoefficientScan[i],category=(at%4)%2+(at/4)%2;
            int value=scan[i]*DequantFactors[(qp%6)*3+category]*(1<<(qp/6));
            if(coreAbs(value)>(1<<20)) r.failed=1;
            v[at]=value;
        }
        int sum=0,count=0,bx=x*4,by=y*4;
        DEC_LOOP for(int k=0;k<4;++k) {
            if(bx>0) { sum+=outputPixels[(by+k)*16+bx-1]; ++count; }
            if(by>0) { sum+=outputPixels[(by-1)*16+bx+k]; ++count; }
        }
        int prediction=count==0?128:(sum+count/2)/count;
        coreTransform(v,true);
        DEC_LOOP for(int i=0;i<16;++i) outputPixels[(by+i/4)*16+bx+i%4]=coreClip(prediction+coreShift(v[i]+32,6));
    }
    int dcValues[8],dc[4],cq=ChromaQp[qp];
    DEC_LOOP for(int plane=0;plane<2;++plane) {
        readCoefficients(r,4,-1,scan);
        DEC_LOOP for(int i=0;i<4;++i) dc[i]=scan[i];
        coreHadamard(dc);
        DEC_LOOP for(int i=0;i<4;++i) dcValues[plane*4+i]=coreShift(dc[i]*DequantFactors[(cq%6)*3]*(1<<(cq/6)),1);
    }
    DEC_LOOP for(int plane=0;plane<2 && !r.failed;++plane) {
        DEC_LOOP for(int i=0;i<4;++i) counts[i]=0;
        DEC_LOOP for(int block=0;block<4 && !r.failed;++block) {
            int x=block%2,y=block/2,left=(block+3)%4,top=(block+2)%4;
            int nc=x>0 && y>0?(counts[left]+counts[top]+1)/2:(x>0?counts[left]:(y>0?counts[top]:0));
            counts[block]=readCoefficients(r,15,nc,scan); v[0]=dcValues[plane*4+block];
            DEC_LOOP for(int i=1;i<16;++i) {
                int at=CoefficientScan[i],category=(at%4)%2+(at/4)%2;
                int value=scan[i-1]*DequantFactors[(cq%6)*3+category]*(1<<(cq/6));
                if(coreAbs(value)>(1<<20)) r.failed=1;
                v[at]=value;
            }
            coreTransform(v,true);
            DEC_LOOP for(int i=0;i<16;++i) outputPixels[256+plane*64+(y*4+i/4)*8+x*4+i%4]=coreClip(128+coreShift(v[i]+32,6));
        }
    }
    // HLSL表达式不依赖C++短路求值顺序；先推进游标，再检查剩余填充位。
    uint trailingBit=bits(r,1);
    if(trailingBit!=1 || r.end-r.bit>7) r.failed=1;
    DEC_LOOP while(r.bit<r.end && !r.failed) { if(bits(r,1)!=0) r.failed=1; }
}
#undef DEC_INLINE
#undef DEC_REF
#undef DEC_ARRAY
#undef DEC_OUT
#undef DEC_LOOP
