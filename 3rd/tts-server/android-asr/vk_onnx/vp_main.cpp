#include "vp_onnx_loader.h"
#include "vp_vk_runtime.h"
#include "vp_gles_runtime.h"

#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <vector>

int main(int argc, char** argv) {
    const char* model_path = "/data/local/tmp/asr_bench/eres2net_base.onnx";
    int T = 300;
    int iters = 5;
    bool use_gles = false;
    bool allow_fp16 = true;
    const char* dump_path = nullptr;

    for (int i = 1; i < argc; i++) {
        if (strcmp(argv[i], "--model") == 0 && i + 1 < argc) model_path = argv[++i];
        else if (strcmp(argv[i], "--T") == 0 && i + 1 < argc) T = atoi(argv[++i]);
        else if (strcmp(argv[i], "--iters") == 0 && i + 1 < argc) iters = atoi(argv[++i]);
        else if (strcmp(argv[i], "--gles") == 0) use_gles = true;
        else if (strcmp(argv[i], "--compute") == 0) use_gles = false;
        else if (strcmp(argv[i], "--no-fp16") == 0) allow_fp16 = false;
        else if (strcmp(argv[i], "--dump") == 0 && i + 1 < argc) dump_path = argv[++i];
    }

    auto t0 = std::chrono::steady_clock::now();
    Eres2NetModel model;
    if (!load_eres2net_onnx(model_path, model)) {
        fprintf(stderr, "Failed to load ERes2Net ONNX: %s\n", model_path);
        return 1;
    }
    auto t1 = std::chrono::steady_clock::now();
    double parse_ms = std::chrono::duration<double, std::milli>(t1 - t0).count();

    std::vector<float> x(size_t(T) * 80);
    for (size_t i = 0; i < x.size(); i++) x[i] = std::sin(float(i) * 0.01f);

    VpVkRuntime vk_rt;
    VpGlesRuntime gl_rt;
    if (use_gles) {
        if (!gl_rt.init(model, T, allow_fp16)) { fprintf(stderr, "VpGles init failed\n"); return 1; }
    } else {
        if (!vk_rt.init(model, T, allow_fp16)) { fprintf(stderr, "VpVk init failed\n"); return 1; }
    }
    auto t2 = std::chrono::steady_clock::now();
    double gpu_init_ms = std::chrono::duration<double, std::milli>(t2 - t1).count();

    std::vector<float> emb;
    auto run_one = [&]() -> double {
        auto s = std::chrono::steady_clock::now();
        bool ok = use_gles ? gl_rt.run(x.data(), T, emb) : vk_rt.run(x.data(), T, emb);
        if (!ok) { fprintf(stderr, "Run failed\n"); exit(1); }
        return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - s).count();
    };

    double warm_ms = run_one();
    double sum = 0, mn = 1e9;
    for (int i = 0; i < iters; i++) {
        double dt = run_one();
        sum += dt;
        if (dt < mn) mn = dt;
    }

    double norm = 0;
    for (float v : emb) norm += double(v) * v;
    norm = std::sqrt(norm);

    const char* dev = use_gles ? gl_rt.device_name() : vk_rt.device_name();
    const char* lbl = use_gles ? gl_rt.tier_label().c_str() : vk_rt.tier_label().c_str();
    printf("VP [%s] %s T=%d: parse=%.1fms gpu_init=%.1fms warmup=%.1fms | avg=%.1fms min=%.1fms | norm=%.4f y[0..4]=[%.4f,%.4f,%.4f,%.4f,%.4f]\n",
           dev, lbl, T, parse_ms, gpu_init_ms, warm_ms, sum / iters, mn, norm,
           emb[0], emb[1], emb[2], emb[3], emb[4]);

    if (dump_path) {
        std::ofstream f(dump_path, std::ios::binary);
        f.write(reinterpret_cast<const char*>(emb.data()), emb.size() * sizeof(float));
    }
    return 0;
}
