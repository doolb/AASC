#pragma once
#include <cstdint>
#include <vector>
#include <stdexcept>
// 参数集解析专用：每次读取均检查真实 RBSP 边界，不用补零掩盖截断。
struct HeaderBits {
    const std::vector<uint8_t>& data;
    unsigned bit=0;
    uint32_t get(unsigned count) {
        if(count>32 || bit>data.size()*8 || count>data.size()*8-bit) throw std::runtime_error("truncated H264 header");
        uint32_t value=0;
        for(unsigned i=0;i<count;++i,++bit) value=(value<<1)|((data[bit/8]>>(7-bit%8))&1);
        return value;
    }
    uint32_t ue() {
        unsigned zeros=0;
        while(get(1)==0) if(++zeros>23) throw std::runtime_error("H264 header Golomb limit");
        return ((1u<<zeros)-1)+get(zeros);
    }
    int se() { unsigned n=ue(); return n&1?int((n+1)/2):-int(n/2); }
    void end() {
        if(get(1)!=1) throw std::runtime_error("missing header trailing bit");
        while(bit%8) if(get(1)) throw std::runtime_error("invalid header padding");
        if(bit!=data.size()*8) throw std::runtime_error("unsupported header extension");
    }
};
