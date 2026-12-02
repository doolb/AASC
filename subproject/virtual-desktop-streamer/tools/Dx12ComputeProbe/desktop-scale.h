#pragma once
#include <algorithm>
#include <cstdint>
#include <stdexcept>

// 只描述编码边界，不更改DXGI桌面模式；整数比例避免浮点舍入越过边界。
namespace desktop_scale {
struct Size { unsigned width, height; };
inline void validate(unsigned w,unsigned h) {
    if(w==0 && h==0) return;
    if(w<16 || h<16 || w>4096 || h>4096 || (w&1) || (h&1) || uint64_t(w)*h>4194304)
        throw std::runtime_error("invalid encoding bounds");
}
inline Size fit(unsigned w,unsigned h,unsigned mw,unsigned mh,bool orient) {
    validate(mw,mh);
    if(!w || !h) throw std::runtime_error("empty source dimensions");
    if(orient && h>w) std::swap(mw,mh);
    unsigned ow=w,oh=h;
    if(mw && (w>mw || h>mh)) {
        if(uint64_t(mw)*h<=uint64_t(mh)*w) {ow=mw;oh=unsigned(uint64_t(h)*mw/w);}
        else {oh=mh;ow=unsigned(uint64_t(w)*mh/h);}
    }
    ow&=~1u;oh&=~1u;
    if(ow<2 || oh<2 || ow>4096 || oh>4096 || uint64_t(ow)*oh>4194304) throw std::runtime_error("unsupported encoding dimensions");
    return {ow,oh};
}
}
