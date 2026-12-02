#pragma once
#include "h264-ipcm.h"
#include "cavlc-tables.h"
#include <array>

namespace probe::h264 {
// 输入已经按标准扫描顺序排列，位置递增；返回非零数供相邻块推导 nC。
inline int cavlc(Bits& bits, const int* scan, int length, int context) {
    if ((length!=4 && length!=15 && length!=16) || context < -1 || context > 16 || (length==4)!=(context==-1))
        throw std::runtime_error("invalid CAVLC block");
    int positions[16],levels[16],total=0;
    for (int i=0;i<length;++i) if (scan[i]) { positions[total]=i; levels[total++]=scan[i]; }
    int trailing=0;
    while (trailing<std::min(3,total) && std::abs(levels[total-1-trailing])==1) ++trailing;
    const int offset=h264e_g_coeff_token[context<0 ? 17 : context];
    const int token=h264e_g_coeff_token[offset+trailing+4*(total-trailing)];
    bits.put(offset==230 ? token : token>>4, offset==230 ? 6 : (token&15)+1);
    if (!total) return 0;
    for (int i=0;i<trailing;++i) bits.put(levels[total-1-i]<0,1);
    int suffix=(total>10 && trailing<3) ? 1 : 0;
    for (int i=total-1-trailing;i>=0;--i) {
        const int level=levels[i], magnitude=std::abs(level);
        if (magnitude>32767) throw std::runtime_error("CAVLC level overflow");
        int code=2*magnitude-2+(level<0);
        if (i==total-1-trailing && trailing<3) code-=2;
        // 反推标准 level_prefix/suffix，包括 suffixLength=0 的两种转义边界。
        int prefix=0, size=0, remainder=0;
        for (;prefix<32;++prefix) {
            size=prefix==14 && suffix==0 ? 4 : (prefix>=15 ? prefix-3 : suffix);
            int base=std::min(15,prefix)<<suffix;
            if (prefix>=15 && suffix==0) base+=15;
            if (prefix>=16) base+=(1<<(prefix-3))-4096;
            remainder=code-base;
            if (remainder>=0 && remainder<(1<<size)) break;
        }
        if (prefix>=32) throw std::runtime_error("CAVLC escape overflow");
        bits.put(0,prefix); bits.put(1,1); bits.put(remainder,size);
        if (!suffix) suffix=1;
        if (magnitude>(3<<(suffix-1)) && suffix<6) ++suffix;
    }
    int zeros=positions[total-1]+1-total;
    if (total<length) {
        const auto* table=length==4 ? h264e_g_total_zeros_cr_2x2 : h264e_g_total_zeros;
        const int code=table[table[total-1]+zeros]; bits.put(code>>4,code&15);
    }
    for (int i=total-1;i>0 && zeros;--i) {
        const int run=positions[i]-positions[i-1]-1;
        const int code=h264e_g_run_before[h264e_g_run_before[zeros-1]+run];
        bits.put(code>>4,code&15); zeros-=run;
    }
    return total;
}
inline constexpr int zigzag[16]={0,1,4,8,5,2,3,6,9,12,13,10,7,11,14,15};
inline constexpr int blockScan[16]={0,1,4,5,2,3,6,7,8,9,12,13,10,11,14,15};
// 每宏块 392 个系数（含8个色度DC）+384个重建像素。
inline constexpr int intraStride=776;
inline std::vector<uint8_t> intraFrame(const std::vector<int32_t>& data, uint32_t width, uint32_t height,
                                     int qp, unsigned frameIndex, bool bands=false) {
    const unsigned count=((width+15)/16)*((height+15)/16);
    if (qp<0 || qp>51 || data.size()!=size_t(count)*intraStride) throw std::runtime_error("invalid intra data");
    std::vector<uint8_t> result;
    result.reserve(size_t(count)*128);
    const unsigned mw=(width+15)/16,rows=(((height+15)/16)+15)/16;
    const unsigned perSlice=bands?mw*rows:1;
    std::vector<std::array<int,24>> allCounts(count);
    Bits b;
    for (unsigned mb=0;mb<count;++mb) {
        const auto* coefficients=data.data()+mb*intraStride;
        if(mb%perSlice==0) { b=Bits{}; b.ue(mb); b.ue(7); b.ue(0); b.put(0,4); b.ue(frameIndex%2);
        b.put(0,1); b.put(0,1); b.se(qp-26); b.ue(1); }
        b.ue(0); // I_NxN，SPS只允许4×4变换
        b.put(65535,16); // 全部使用预测模式DC，预测模式本身也是DC
        b.ue(0); // intra_chroma_pred_mode = DC
        b.ue(0); // intra coded_block_pattern 映射：codeNum 0 -> CBP 47（所有AC和DC存在）
        b.se(0); // mb_qp_delta
        auto& counts=allCounts[mb];
        const bool left=bands && mb%mw>0,top=bands && mb%perSlice>=mw;
        for (int index=0;index<16;++index) {
            const int raster=blockScan[index], x=raster%4,y=raster/4;
            const int a=x?counts[raster-1]:(left?allCounts[mb-1][y*4+3]:0);
            const int c=y?counts[raster-4]:(top?allCounts[mb-mw][12+x]:0);
            const int nc=(x || left) && (y || top)?(a+c+1)/2:((x || left)?a:c);
            int scan[16]; for (int z=0;z<16;++z) scan[z]=coefficients[index*16+zigzag[z]];
            counts[raster]=cavlc(b,scan,16,nc);
        }
        for (int plane=0;plane<2;++plane) {
            cavlc(b,coefficients+384+plane*4,4,-1);
        }
        for (int plane=0;plane<2;++plane) {
            const int base=16+plane*4;
            for (int block=0;block<4;++block) {
                const int x=block%2,y=block/2;
                const int a=x?counts[base+block-1]:(left?allCounts[mb-1][base+y*2+1]:0);
                const int c=y?counts[base+block-2]:(top?allCounts[mb-mw][base+2+x]:0);
                const int nc=(x || left) && (y || top)?(a+c+1)/2:((x || left)?a:c);
                int ac[15]; for (int z=1;z<16;++z) ac[z-1]=coefficients[256+plane*64+block*16+zigzag[z]];
                counts[base+block]=cavlc(b,ac,15,nc);
            }
        }
        if((mb+1)%perSlice==0 || mb+1==count) {
            const auto packet=nal(0x65,b.finish()); result.insert(result.end(),packet.begin(),packet.end());
        }
    }
    return result;
}
}
