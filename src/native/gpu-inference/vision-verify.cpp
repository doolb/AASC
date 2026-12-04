#include "vision-encoder.h"
#include <cmath>
#include <cstdio>
#include <stdexcept>
#include <map>

// 仅用于独立数值验证，正式运行资源清单不收集此程序。
int main(int argc, char** argv) {
    if (argc != 3) return 2;
    try {
        aasc_gpu::ImageFeatures reference;
        std::map<std::string, std::vector<float>> intermediate;
        { aasc_gpu::VisionEncoder cpu; cpu.load(argv[1], true);
            cpu.diagnostic = [&](const std::string& name, const std::vector<float>& data) { if (intermediate.size() < 20) intermediate[name] = data; };
            reference = cpu.encode(argv[2]); }
        aasc_gpu::VisionEncoder gpu; gpu.load(argv[1]);
        gpu.diagnostic = [&](const std::string& name, const std::vector<float>& data) {
            const auto found = intermediate.find(name); if (found == intermediate.end() || found->second.size() != data.size()) return;
            double dot = 0, a = 0, b = 0;
            for (size_t i = 0; i < data.size(); ++i) { const double x = found->second[i], y = data[i]; dot += x*y; a += x*x; b += y*y; }
            fprintf(stderr, "numeric %s n=%zu cosine=%.8f ref=%.5f gpu=%.5f\n", name.c_str(), data.size(), dot/sqrt(a*b), found->second[0], data[0]);
        };
        const auto actual = gpu.encode(argv[2]);
        auto compare = [](const std::vector<float>& expected, const std::vector<float>& values) {
            if (expected.size() != values.size()) throw std::runtime_error("视觉维度不一致");
            if (expected.empty()) return 1.0;
            double dot = 0, a = 0, b = 0;
            for (size_t i = 0; i < values.size(); ++i) { dot += double(expected[i]) * values[i]; a += double(expected[i]) * expected[i]; b += double(values[i]) * values[i]; }
            const double cosine = dot / sqrt(a * b);
            if (!std::isfinite(cosine) || cosine < 0.99) throw std::runtime_error("GPU视觉数值不符: " + std::to_string(cosine));
            return cosine;
        };
        printf("embedding_cosine=%.9f deepstack_cosine=%.9f tokens=%d grid=%dx%d\n",
            compare(reference.embedding, actual.embedding), compare(reference.deepstack, actual.deepstack), actual.width * actual.height,
            actual.width, actual.height);
        return 0;
    } catch (const std::exception& error) { fprintf(stderr, "%s\n", error.what()); return 1; }
}
