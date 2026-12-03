#pragma once
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <limits>
#include <stdexcept>
#include <string>
#include <vector>

namespace probe {
struct Options {
    uint32_t width = 1280, height = 720, iterations = 100;
    int adapter = -1;
    uint32_t qp = 26;
    std::string videoMode = "ipcm", encodeSink = "none";
    bool cpuBenchmark = false;
    std::string entropy = "cpu", verification = "full";
    // staged仅供探针对照；生产默认合并回读。非零预读上限用于强制覆盖补拷贝分支。
    std::string packetReadback = "combined";
    uint32_t packetPrefetchBytes = 0;
    bool packetStdout = false;
    std::string pattern = "noise", shaderDirectory, dumpPrefix;
    std::string input = "buffer", sequence = "static", h264Output;
};
inline const std::array<std::string, 9> patterns = {
    "black", "white", "red", "green", "blue", "gradient", "checker", "noise", "mixed"
};

// 在任何帧缓冲分配前限制维度、总像素数与循环次数；偶数尺寸允许非4/8倍数。
inline void validate(const Options& o) {
    if(o.packetReadback!="combined" && o.packetReadback!="staged") throw std::runtime_error("unknown packet readback mode");
    if(o.packetStdout && (o.entropy!="gpu" || o.encodeSink!="memory")) throw std::runtime_error("packet stdout requires GPU memory encoding");
    if(o.packetPrefetchBytes && (o.packetReadback!="combined" || o.packetPrefetchBytes<4 || o.packetPrefetchBytes>67108864 || o.packetPrefetchBytes%4))
        throw std::runtime_error("packet prefetch must be aligned, 4..67108864, combined only");
    if (o.entropy!="cpu" && o.entropy!="gpu") throw std::runtime_error("unknown entropy backend");
    if (o.verification!="full" && o.verification!="packet") throw std::runtime_error("unknown verification mode");
    if (o.entropy=="gpu" && (o.videoMode!="intra" || o.encodeSink=="none")) throw std::runtime_error("GPU entropy requires intra encoding");
    if (o.verification=="packet" && (o.entropy!="gpu" || !o.dumpPrefix.empty())) throw std::runtime_error("packet verification requires GPU entropy and rejects dump");
    if (o.encodeSink!="none" && o.encodeSink!="memory" && o.encodeSink!="file") throw std::runtime_error("unknown encode sink");
    if ((o.encodeSink=="file") != !o.h264Output.empty()) throw std::runtime_error("file sink requires h264-output; other sinks reject it");
    if (o.encodeSink=="memory" && !o.dumpPrefix.empty()) throw std::runtime_error("memory sink rejects file dumps");
    if (o.cpuBenchmark && (o.videoMode!="intra" || o.encodeSink=="none")) throw std::runtime_error("CPU benchmark requires intra encoding");
    if (o.qp > 51) throw std::runtime_error("QP must be 0..51");
    if (o.videoMode != "ipcm" && o.videoMode != "intra") throw std::runtime_error("unknown video mode");
    if (o.width < 2 || o.height < 2 || o.width > 4096 || o.height > 4096 ||
        (o.width & 1) || (o.height & 1) || uint64_t(o.width) * o.height > 4194304)
        throw std::runtime_error("width/height must be even, 2..4096, at most 4194304 pixels");
    if (o.iterations < 100 || o.iterations > 1000)
        throw std::runtime_error("iterations must be 100..1000");
    if (o.adapter < -1) throw std::runtime_error("adapter must be a nonnegative DXGI index");
    if (std::find(patterns.begin(), patterns.end(), o.pattern) == patterns.end())
        throw std::runtime_error("unknown pattern");
    if (o.input != "buffer" && o.input != "shared-texture") throw std::runtime_error("unknown input mode");
    if (o.sequence != "static" && o.sequence != "alternating" && o.sequence != "burst") throw std::runtime_error("unknown sequence");
}
inline uint32_t parseUnsigned(const std::string& s) {
    if (s.empty() || s.find_first_not_of("0123456789") != std::string::npos)
        throw std::runtime_error("expected unsigned decimal integer");
    const auto n = std::stoull(s);
    if (n > std::numeric_limits<uint32_t>::max()) throw std::runtime_error("integer overflow");
    return uint32_t(n);
}
inline Options parseOptions(const std::vector<std::string>& args) {
    Options o; bool explicitSink=false;
    for (size_t i = 0; i < args.size(); i += 2) {
        if (i + 1 == args.size()) throw std::runtime_error("missing argument value");
        const auto& key = args[i]; const auto& value = args[i + 1];
        if (key == "--entropy") { o.entropy=value; continue; }
        if (key == "--packet-readback") { o.packetReadback=value; continue; }
        if (key == "--packet-prefetch-bytes") { o.packetPrefetchBytes=parseUnsigned(value); continue; }
        if (key == "--packet-stdout") {
            if(value!="on" && value!="off") throw std::runtime_error("packet stdout must be on or off");
            o.packetStdout=value=="on";continue;
        }
        if (key == "--verification") { o.verification=value; continue; }
        if (key == "--encode-sink") { o.encodeSink=value; explicitSink=true; continue; }
        if (key == "--cpu-benchmark") {
            if (value!="on" && value!="off") throw std::runtime_error("CPU benchmark must be on or off");
            o.cpuBenchmark=value=="on"; continue;
        }
        if (key == "--qp") { o.qp = parseUnsigned(value); continue; }
        if (key == "--video-mode") { o.videoMode = value; continue; }
        if (key == "--width") { o.width = parseUnsigned(value); continue; }
        if (key == "--height") { o.height = parseUnsigned(value); continue; }
        if (key == "--iterations") { o.iterations = parseUnsigned(value); continue; }
        if (key == "--pattern") { o.pattern = value; continue; }
        if (key == "--shader-dir") { o.shaderDirectory = value; continue; }
        if (key == "--dump-prefix") { o.dumpPrefix = value; continue; }
        if (key == "--input") { o.input = value; continue; }
        if (key == "--sequence") { o.sequence = value; continue; }
        if (key == "--h264-output") {
            if (value.empty()) throw std::runtime_error("empty H264 output path");
            o.h264Output = value; continue;
        }
        if (key == "--adapter") {
            const auto index = parseUnsigned(value);
            if (index > 128) throw std::runtime_error("adapter index too large");
            o.adapter = int(index); continue;
        }
        throw std::runtime_error("unknown argument: " + key);
    }
    if (!explicitSink) o.encodeSink=!o.h264Output.empty() ? "file" : (o.videoMode=="intra" ? "memory" : "none");
    validate(o); return o;
}

// 预算只在有效码流后增长；预留50%并对齐4KB，避免帧间抖动引发反复补拷贝。
// 使用64位中间值，先限制容量再转size_t；小图及容量上界同样安全。
inline size_t packetBudget(size_t capacity,size_t previous,size_t observed) {
    if(!capacity || previous>capacity || observed>capacity) throw std::runtime_error("invalid packet budget");
    const uint64_t wanted=(uint64_t(observed)+observed/2+4095)&~uint64_t(4095);
    return size_t(std::min<uint64_t>(capacity,std::max<uint64_t>(previous,std::max<uint64_t>(65536,wanted))));
}

// C++ 的负数除法向零截断，因此显式实现向下取整，与HLSL算术右移一致。
inline int floorDivide(int value, int divisor) {
    const int q = value / divisor, r = value % divisor;
    return q - (r < 0 ? 1 : 0);
}
inline uint32_t nextRandom(uint32_t& state) {
    state ^= state << 13; state ^= state >> 17; state ^= state << 5; return state;
}
inline std::vector<uint32_t> makePixels(const Options& o) {
    validate(o);
    std::vector<uint32_t> pixels(size_t(o.width) * o.height);
    uint32_t seed = 0x6412ac5u;
    const std::array<uint32_t, 4> mixed = {0x00ff0000u, 0x0000ff00u, 0x000000ffu, 0x00ffffffu};
    for (uint32_t y = 0; y < o.height; ++y) for (uint32_t x = 0; x < o.width; ++x) {
        const size_t i = size_t(y) * o.width + x;
        uint32_t rgb = 0;
        if (o.pattern == "white") rgb = 0xffffffu;
        if (o.pattern == "red") rgb = 0xff0000u;
        if (o.pattern == "green") rgb = 0x00ff00u;
        if (o.pattern == "blue") rgb = 0x0000ffu;
        if (o.pattern == "gradient") rgb = ((x * 255 / (o.width - 1)) << 16) |
            ((y * 255 / (o.height - 1)) << 8) | ((x + y) % 256);
        if (o.pattern == "checker") rgb = ((x / 3 + y / 5) & 1) ? 0xffffffu : 0;
        if (o.pattern == "noise") rgb = nextRandom(seed) & 0xffffffu;
        if (o.pattern == "mixed") rgb = mixed[(y & 1) * 2 + (x & 1)];
        // alpha故意变化，确保测试捕获错误读取alpha或通道排序的实现。
        pixels[i] = rgb | ((uint32_t(i) & 255) << 24);
    }
    return pixels;
}
inline std::vector<int32_t> colorReference(const std::vector<uint32_t>& pixels, const Options& o) {
    const size_t count = size_t(o.width) * o.height;
    if (pixels.size() != count) throw std::runtime_error("invalid BGRA buffer length");
    std::vector<int32_t> result(count + count / 2);
    for (size_t i = 0; i < count; ++i) {
        const int r = (pixels[i] >> 16) & 255, g = (pixels[i] >> 8) & 255, b = pixels[i] & 255;
        result[i] = std::clamp(floorDivide(11966*r + 40254*g + 4064*b + 32768, 65536) + 16, 16, 235);
    }
    for (uint32_t y = 0; y < o.height; y += 2) for (uint32_t x = 0; x < o.width; x += 2) {
        int r = 0, g = 0, b = 0;
        for (uint32_t dy = 0; dy < 2; ++dy) for (uint32_t dx = 0; dx < 2; ++dx) {
            const auto p = pixels[size_t(y + dy) * o.width + x + dx];
            r += (p >> 16) & 255; g += (p >> 8) & 255; b += p & 255;
        }
        const size_t chroma = size_t(y / 2) * (o.width / 2) + x / 2;
        result[count + chroma] = std::clamp(floorDivide(-6596*r - 22189*g + 28785*b + 131072, 262144) + 128, 16, 240);
        result[count + count / 4 + chroma] = std::clamp(floorDivide(28785*r - 26145*g - 2640*b + 131072, 262144) + 128, 16, 240);
    }
    return result;
}
inline uint32_t blockCount(const Options& o) { return ((o.width + 3) / 4) * ((o.height + 3) / 4); }
inline std::vector<int32_t> makeResiduals(uint32_t blocks) {
    std::vector<int32_t> result(size_t(blocks) * 16);
    uint32_t seed = 0x6c0ffeeu;
    for (auto& value : result) value = int32_t(nextRandom(seed) % 511) - 255;
    // 每批包含零、正负极值、脉冲和棋盘块；其余是确定性的有符号噪声。
    for (uint32_t block = 0; block < std::min(blocks, 5u); ++block) for (uint32_t i = 0; i < 16; ++i) {
        switch (block) {
        case 0: result[block*16+i] = 0; break;
        case 1: result[block*16+i] = 255; break;
        case 2: result[block*16+i] = -255; break;
        case 3: result[block*16+i] = i == 0 ? 255 : 0; break;
        case 4: result[block*16+i] = ((i / 4 + i % 4) & 1) ? -255 : 255; break;
        }
    }
    return result;
}
inline std::vector<int32_t> transformReference(const std::vector<int32_t>& input) {
    if (input.size() % 16) throw std::runtime_error("residual buffer must contain whole 4x4 blocks");
    // 独立的矩阵乘法参考，与GPU的行列蝶形运算分离。
    constexpr int matrix[4][4] = {{1,1,1,1},{2,1,-1,-2},{1,-1,-1,1},{1,-2,2,-1}};
    std::vector<int32_t> output(input.size());
    for (size_t start = 0; start < input.size(); start += 16)
        for (int y = 0; y < 4; ++y) for (int x = 0; x < 4; ++x) {
            int sum = 0;
            for (int i = 0; i < 4; ++i) for (int j = 0; j < 4; ++j)
                sum += matrix[y][i] * input[start+i*4+j] * matrix[x][j];
            output[start+y*4+x] = sum;
        }
    return output;
}
struct Comparison { size_t mismatches = 0, first = 0; int32_t expected = 0, actual = 0; };
inline Comparison compare(const std::vector<int32_t>& expected, const std::vector<int32_t>& actual) {
    if (expected.size() != actual.size()) throw std::runtime_error("result length mismatch");
    Comparison report;
    for (size_t i = 0; i < expected.size(); ++i) if (expected[i] != actual[i]) {
        if (report.mismatches++ == 0) { report.first = i; report.expected = expected[i]; report.actual = actual[i]; }
    }
    return report;
}
inline double percentile(std::vector<double> values, double fraction) {
    if (values.empty()) throw std::runtime_error("empty timing sample");
    std::sort(values.begin(), values.end());
    return values.at(size_t(std::ceil(fraction * values.size())) - 1);
}
}
