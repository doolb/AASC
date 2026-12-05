#include "qwen35_vit_vk.h"
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <string>
#include <vector>

// 独立 Qwen3.5 ViT (visual.mnn) 自研 Vulkan 基准与数值对齐工具
// 用法: ./vk_vit_bench <model_dir> [ref_embedding.bin] [src_w] [src_h] [grid_w] [grid_h] [iters]
int main(int argc, char** argv) {
    if (argc < 2) {
        fprintf(stderr, "Usage: %s <model_dir> [ref_embedding.bin] [src_w=416] [src_h=416] [grid_w=26] [grid_h=26] [iters=5]\n", argv[0]);
        return 2;
    }
    const std::string model_dir = argv[1];
    const std::string ref_path = (argc >= 3 && argv[2][0] != '\0') ? argv[2] : "";
    const int src_w  = (argc >= 4) ? std::atoi(argv[3]) : 416;
    const int src_h  = (argc >= 5) ? std::atoi(argv[4]) : 416;
    const int grid_w = (argc >= 6) ? std::atoi(argv[5]) : 26;
    const int grid_h = (argc >= 7) ? std::atoi(argv[6]) : 26;
    const int iters  = (argc >= 8) ? std::atoi(argv[7]) : 5;

    Qwen35VitModel model;
    if (!model.load(model_dir)) {
        fprintf(stderr, "Failed to load visual.mnn from %s\n", model_dir.c_str());
        return 1;
    }

    Qwen35VitVkRuntime rt;
    if (!rt.init(model, std::max(1024, grid_w * grid_h), std::max(4096 * 3072, src_w * src_h))) {
        fprintf(stderr, "Failed to init Qwen35VitVkRuntime\n");
        return 1;
    }
    printf("Device: %s | src=%dx%d -> grid=%dx%d (%d patches, %d merged tokens)\n",
           rt.device_name().c_str(), src_w, src_h, grid_w, grid_h, grid_w * grid_h, (grid_w * grid_h) / 4);

    // 与 test416.png (np.linspace(0, 255, src, dtype=uint8)) 完全一致的渐变测试图
    std::vector<uint8_t> rgba(size_t(src_w) * src_h * 4);
    for (int y = 0; y < src_h; ++y) {
        uint8_t g = static_cast<uint8_t>(255.0 * y / std::max(1, src_h - 1));
        for (int x = 0; x < src_w; ++x) {
            uint8_t r = static_cast<uint8_t>(255.0 * x / std::max(1, src_w - 1));
            size_t idx = (size_t(y) * src_w + x) * 4;
            rgba[idx + 0] = r;
            rgba[idx + 1] = g;
            rgba[idx + 2] = 128;
            rgba[idx + 3] = 255;
        }
    }

    std::vector<float> emb;
    double first_ms = 0.0;
    if (!rt.encode_rgba(rgba.data(), src_w, src_h, grid_w, grid_h, emb, &first_ms)) {
        fprintf(stderr, "encode_rgba warmup failed\n");
        return 1;
    }

    double sum_ms = 0.0, min_ms = 1e9;
    for (int i = 0; i < iters; ++i) {
        double ms = 0.0;
        if (!rt.encode_rgba(rgba.data(), src_w, src_h, grid_w, grid_h, emb, &ms)) {
            fprintf(stderr, "encode_rgba iter %d failed\n", i);
            return 1;
        }
        sum_ms += ms;
        if (ms < min_ms) min_ms = ms;
    }
    printf("Custom Vulkan ViT: first=%.1f ms, avg(%d)=%.1f ms, min=%.1f ms | out[0..3]=[%.5f, %.5f, %.5f, %.5f]\n",
           first_ms, iters, sum_ms / iters, min_ms, emb[0], emb[1], emb[2], emb[3]);

    if (!ref_path.empty()) {
        std::ifstream rf(ref_path, std::ios::binary);
        if (!rf) {
            fprintf(stderr, "Cannot open reference file %s\n", ref_path.c_str());
            return 1;
        }
        std::vector<float> ref(emb.size());
        rf.read(reinterpret_cast<char*>(ref.data()), static_cast<std::streamsize>(ref.size() * 4));
        if (rf.gcount() != static_cast<std::streamsize>(ref.size() * 4)) {
            fprintf(stderr, "Reference size mismatch\n");
            return 1;
        }
        double dot = 0, a = 0, b = 0, max_diff = 0;
        for (size_t i = 0; i < emb.size(); ++i) {
            double x = ref[i], y = emb[i];
            dot += x * y; a += x * x; b += y * y;
            double d = std::fabs(x - y);
            if (d > max_diff) max_diff = d;
        }
        double cosine = dot / std::sqrt(a * b);
        printf("Accuracy vs MNN CPU: cosine=%.8f, max_abs_diff=%.6f, ref[0..3]=[%.5f, %.5f, %.5f, %.5f]\n",
               cosine, max_diff, ref[0], ref[1], ref[2], ref[3]);
    }
    return 0;
}
