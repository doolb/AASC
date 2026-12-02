#pragma once
#include "bit-reader.h"
#include <array>
struct SequenceParameters {
    unsigned id=0,profile=0,frameBits=0,pocType=0,pocBits=0,mw=0,mh=0,width=0,height=0;
    bool deltaZero=false;
};
struct PictureParameters {
    unsigned id=0,sps=0;
    int qp=26,chroma=0;
    bool cabac=false,bottomPoc=false,deblock=false,redundant=false;
};
inline void readHrd(HeaderBits& b) {
    unsigned count=b.ue()+1;
    if(count>32) throw std::runtime_error("HRD CPB limit");
    b.get(8);
    for(unsigned i=0;i<count;++i) { b.ue();b.ue();b.get(1); }
    b.get(20);
}
inline void readVui(HeaderBits& b) {
    if(b.get(1)) { unsigned aspect=b.get(8); if(aspect==255) { b.get(16);b.get(16); } }
    if(b.get(1)) b.get(1);
    if(b.get(1)) { b.get(4); if(b.get(1)) b.get(24); }
    if(b.get(1)) { b.ue();b.ue(); }
    if(b.get(1)) { b.get(32);b.get(32);b.get(1); }
    bool nal=b.get(1)!=0; if(nal) readHrd(b);
    bool vcl=b.get(1)!=0; if(vcl) readHrd(b);
    if(nal || vcl) b.get(1);
    b.get(1);
    if(b.get(1)) { b.get(1); for(unsigned i=0;i<6;++i) b.ue(); }
}
inline SequenceParameters readSps(const std::vector<uint8_t>& raw) {
    HeaderBits b{raw}; SequenceParameters s;
    s.profile=b.get(8); unsigned constraints=b.get(8); b.get(8); s.id=b.ue();
    if((s.profile!=66 && s.profile!=77) || s.id>31 || (constraints&3)) throw std::runtime_error("unsupported H264 profile/SPS");
    s.frameBits=b.ue()+4; s.pocType=b.ue();
    if(s.frameBits>16 || s.pocType>2) throw std::runtime_error("invalid SPS frame/POC width");
    if(s.pocType==0) { s.pocBits=b.ue()+4; if(s.pocBits>16) throw std::runtime_error("POC width limit"); }
    if(s.pocType==1) {
        s.deltaZero=b.get(1)!=0; b.se();b.se(); unsigned cycle=b.ue();
        if(cycle>255) throw std::runtime_error("POC cycle limit");
        for(unsigned i=0;i<cycle;++i) b.se();
    }
    b.ue();b.get(1); s.mw=b.ue()+1;s.mh=b.ue()+1;
    if(s.mw>256 || s.mh>256 || s.mw*s.mh>16384 || !b.get(1)) throw std::runtime_error("only bounded progressive H264 supported");
    b.get(1); unsigned left=0,right=0,top=0,bottom=0;
    if(b.get(1)) { left=b.ue();right=b.ue();top=b.ue();bottom=b.ue(); }
    if(left || top || (left+right)*2>=s.mw*16 || (top+bottom)*2>=s.mh*16) throw std::runtime_error("unsupported crop origin or size");
    s.width=s.mw*16-2*(left+right);s.height=s.mh*16-2*(top+bottom);
    if(b.get(1)) readVui(b);
    b.end(); return s;
}
inline PictureParameters readPps(const std::vector<uint8_t>& raw) {
    HeaderBits b{raw}; PictureParameters p;
    p.id=b.ue();p.sps=b.ue();p.cabac=b.get(1)!=0;p.bottomPoc=b.get(1)!=0;
    if(p.id>255 || p.sps>31 || b.ue()!=0) throw std::runtime_error("unsupported PPS/slice groups");
    b.ue();b.ue();b.get(1);b.get(2);p.qp=26+b.se();b.se();p.chroma=b.se();
    p.deblock=b.get(1)!=0;b.get(1);p.redundant=b.get(1)!=0;
    if(p.qp<0 || p.qp>51 || p.chroma< -12 || p.chroma>12) throw std::runtime_error("invalid PPS QP");
    b.end();return p;
}
// GPU 索引固定16个uint，保持上传布局明确。0/1为RBSP字节范围，2/3宏块范围，
// 4为绝对位起点，5初始QP，6 CABAC，7去块模式，8/9滤波偏移，10色度QP偏移。
using Slice = std::array<uint32_t,16>;
inline Slice readSlice(const std::vector<uint8_t>& raw,const SequenceParameters& s,const PictureParameters& p) {
    HeaderBits b{raw}; Slice result{};
    result[2]=b.ue();unsigned type=b.ue(),pps=b.ue();
    if(type>9 || type%5!=2 || pps!=p.id || result[2]>=s.mw*s.mh) throw std::runtime_error("only IDR I slices supported");
    result[11]=b.get(s.frameBits);result[12]=b.ue();
    if(s.pocType==0) { result[13]=b.get(s.pocBits); if(p.bottomPoc) b.se(); }
    if(s.pocType==1 && !s.deltaZero) { b.se(); if(p.bottomPoc) b.se(); }
    if(p.redundant && b.ue()!=0) throw std::runtime_error("redundant picture unsupported");
    b.get(2); int qp=p.qp+b.se();
    if(qp<0 || qp>51) throw std::runtime_error("slice QP limit");
    result[5]=unsigned(qp);result[6]=p.cabac;result[10]=uint32_t(p.chroma);
    if(p.deblock) {
        result[7]=b.ue(); if(result[7]>2) throw std::runtime_error("invalid deblock mode");
        if(result[7]!=1) {
            int alpha=b.se(),beta=b.se();
            if(alpha< -6 || alpha>6 || beta< -6 || beta>6) throw std::runtime_error("deblock offset limit");
            result[8]=uint32_t(alpha*2);result[9]=uint32_t(beta*2);
        }
    }
    if(p.cabac) while(b.bit%8) if(b.get(1)!=1) throw std::runtime_error("CABAC alignment bit");
    result[4]=b.bit;return result;
}
