#pragma once
#include <algorithm>
#include <cstdint>
#include <limits>
#include <stdexcept>
#include <vector>

namespace probe::h264 {
// 自写位流器，按H.264 7.3/9.1语法输出；不依赖外部编码器。
class Bits {
    std::vector<uint8_t> bytes;
    unsigned occupied = 0;
public:
    Bits() { bytes.reserve(256); }
    void put(uint32_t value, unsigned count) {
        if (count > 32) throw std::runtime_error("bit count overflow");
        // 每轮填充一个字节的可用位，避免CAVLC高频路径逐位扩展数组。
        while (count) {
            if (!occupied) bytes.push_back(0);
            const unsigned take=std::min(count,8-occupied);
            bytes.back() |= uint8_t(((value>>(count-take))&((1u<<take)-1))<<(8-occupied-take));
            count-=take; occupied=(occupied+take)%8;
        }
    }
    void ue(uint32_t value) {
        if (value == std::numeric_limits<uint32_t>::max()) throw std::runtime_error("Exp-Golomb overflow");
        const uint32_t code = value+1;
        unsigned bits = 0; for (uint32_t n = code; n; n >>= 1) ++bits;
        put(0, bits-1); put(code, bits);
    }
    void se(int32_t value) {
        const int64_t mapped = value <= 0 ? -int64_t(value)*2 : int64_t(value)*2-1;
        if (mapped >= std::numeric_limits<uint32_t>::max()) throw std::runtime_error("signed Exp-Golomb overflow");
        ue(uint32_t(mapped));
    }
    void alignZero() { if (occupied) put(0, 8-occupied); }
    void byte(uint8_t value) {
        if (occupied) throw std::runtime_error("unaligned PCM byte");
        bytes.push_back(value);
    }
    std::vector<uint8_t> finish() { put(1, 1); alignZero(); return bytes; }
};
inline std::vector<uint8_t> nal(uint8_t header, const std::vector<uint8_t>& rbsp) {
    std::vector<uint8_t> result{0,0,0,1,header};
    unsigned zeros = 0;
    for (uint8_t value : rbsp) {
        if (zeros >= 2 && value <= 3) { result.push_back(3); zeros = 0; }
        result.push_back(value); zeros = value == 0 ? zeros+1 : 0;
    }
    return result;
}
class Encoder {
    uint32_t width, height, macroWidth, macroHeight, frameIndex = 0;
public:
    Encoder(uint32_t w, uint32_t h) : width(w), height(h), macroWidth((w+15)/16), macroHeight((h+15)/16) {
        if (w < 2 || h < 2 || w > 4096 || h > 4096 || (w&1) || (h&1) || uint64_t(w)*h > 4194304)
            throw std::runtime_error("invalid H264 dimensions");
    }
    std::vector<uint8_t> headers() const {
        Bits sps;
        sps.put(66,8); sps.put(0xc0,8); sps.put(macroWidth*macroHeight <= 8192 ? 40 : 51,8);
        sps.ue(0);                         // seq_parameter_set_id
        sps.ue(0); sps.ue(2);              // 4位frame_num，POC type 2
        sps.ue(1); sps.put(0,1);           // 一个参考帧，禁止frame_num缺口
        sps.ue(macroWidth-1); sps.ue(macroHeight-1);
        sps.put(1,1); sps.put(1,1);        // progressive，direct_8x8_inference
        const bool crop = width%16 || height%16;
        sps.put(crop,1);
        if (crop) { sps.ue(0); sps.ue((macroWidth*16-width)/2); sps.ue(0); sps.ue((macroHeight*16-height)/2); }
        sps.put(1,1);                      // vui_parameters_present
        sps.put(0,1); sps.put(0,1);        // 无aspect_ratio/overscan
        sps.put(1,1); sps.put(5,3); sps.put(0,1); sps.put(1,1);
        sps.put(1,8); sps.put(1,8); sps.put(1,8); // BT.709 primaries/transfer/matrix，limited-range
        sps.put(1,1); sps.ue(1); sps.ue(1); // 色度居中，匹配2×2 box采样
        sps.put(1,1); sps.put(1,32); sps.put(60,32); sps.put(1,1); // 固定30fps
        sps.put(0,1); sps.put(0,1); sps.put(0,1); // 无HRD/pic_struct
        sps.put(1,1); sps.put(1,1);        // bitstream_restriction / motion_vectors_over_pic_boundaries
        sps.ue(0); sps.ue(0); sps.ue(0); sps.ue(0); sps.ue(0); sps.ue(1);
        auto result = nal(0x67, sps.finish());
        Bits pps;
        pps.ue(0); pps.ue(0); pps.put(0,1); pps.put(0,1); // CAVLC语法模式，兼容I_PCM及4×4残差
        pps.ue(0); pps.ue(0); pps.ue(0); pps.put(0,1); pps.put(0,2);
        pps.se(0); pps.se(0); pps.se(0);
        pps.put(1,1); pps.put(0,1); pps.put(0,1);
        const auto encodedPps = nal(0x68, pps.finish()); result.insert(result.end(), encodedPps.begin(), encodedPps.end());
        return result;
    }
    std::vector<uint8_t> frame(const std::vector<int32_t>& i420) {
        const size_t pixels = size_t(width)*height;
        if (i420.size() != pixels+pixels/2) throw std::runtime_error("invalid I420 sample count");
        for (int32_t sample : i420) if (sample < 0 || sample > 255) throw std::runtime_error("invalid I420 sample value");
        Bits slice;
        slice.ue(0); slice.ue(7); slice.ue(0); slice.put(0,4); slice.ue(frameIndex++%2);
        slice.put(0,1); slice.put(0,1); // IDR参考标记
        slice.se(0); slice.ue(1);      // QP不变，关闭去块以保持PCM逐字节一致
        for (uint32_t my = 0; my < macroHeight; ++my) for (uint32_t mx = 0; mx < macroWidth; ++mx) {
            slice.ue(25); slice.alignZero(); // I_PCM宏块类型与pcm_alignment_zero_bit
            for (unsigned plane = 0; plane < 3; ++plane) {
                const uint32_t block = plane == 0 ? 16 : 8;
                const uint32_t w = plane == 0 ? width : width/2, h = plane == 0 ? height : height/2;
                const size_t offset = plane == 0 ? 0 : pixels + (plane-1)*pixels/4;
                for (uint32_t y = 0; y < block; ++y) for (uint32_t x = 0; x < block; ++x) {
                    const uint32_t px = std::min(mx*block+x,w-1), py = std::min(my*block+y,h-1);
                    slice.byte(uint8_t(i420[offset+size_t(py)*w+px]));
                }
            }
        }
        return nal(0x65, slice.finish());
    }
};
}
