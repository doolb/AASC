#include "onnx_loader.h"
#include "vk_runtime.h"
#include "vk_gfx_runtime.h"
#include "gles_runtime.h"
#include "fbank.h"

#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <cmath>
#include <chrono>
#include <fstream>
#include <vector>

static bool load_wav_16k_mono(const char* path, std::vector<float>& out) {
    std::ifstream f(path, std::ios::binary);
    if (!f) return false;
    char hdr[12];
    f.read(hdr, 12);
    if (memcmp(hdr, "RIFF", 4) != 0 || memcmp(hdr + 8, "WAVE", 4) != 0) return false;
    uint16_t channels = 1, bits = 16;
    while (f) {
        char id[4];
        uint32_t sz = 0;
        f.read(id, 4);
        f.read(reinterpret_cast<char*>(&sz), 4);
        if (!f) break;
        if (memcmp(id, "fmt ", 4) == 0) {
            std::vector<uint8_t> fmt(sz);
            f.read(reinterpret_cast<char*>(fmt.data()), sz);
            memcpy(&channels, fmt.data() + 2, 2);
            memcpy(&bits, fmt.data() + 14, 2);
        } else if (memcmp(id, "data", 4) == 0) {
            if (bits != 16) return false;
            size_t total_samples = sz / 2;
            std::vector<int16_t> pcm(total_samples);
            f.read(reinterpret_cast<char*>(pcm.data()), sz);
            size_t frames = total_samples / channels;
            out.resize(frames);
            for (size_t i = 0; i < frames; i++) {
                float s = 0.0f;
                for (uint16_t c = 0; c < channels; c++) s += pcm[i * channels + c] / 32768.0f;
                out[i] = s / channels;
            }
            return true;
        } else {
            f.seekg(sz, std::ios::cur);
        }
    }
    return false;
}

int main(int argc, char** argv) {
    const char* model_path = "/data/local/tmp/asr_bench/model.int8.onnx";
    const char* tokens_path = "/data/local/tmp/asr_bench/tokens.txt";
    const char* wav_path = nullptr;
    const char* lang = "auto";
    uint32_t T_raw = 50;
    int iters = 5;
    bool allow_int8 = true;
    bool allow_fp16 = true;
    bool force_int8_unaccel = false;
    bool force_gfx = false;
    bool force_gles = false;
    bool force_compute = false;
    bool pure_dev_local = false;
    bool low_priority = false;
    bool profile = false;
    const char* dump_path = nullptr;

    for (int i = 1; i < argc; i++) {
        if (strcmp(argv[i], "--model") == 0 && i + 1 < argc) model_path = argv[++i];
        else if (strcmp(argv[i], "--tokens") == 0 && i + 1 < argc) tokens_path = argv[++i];
        else if (strcmp(argv[i], "--wav") == 0 && i + 1 < argc) wav_path = argv[++i];
        else if (strcmp(argv[i], "--lang") == 0 && i + 1 < argc) lang = argv[++i];
        else if (strcmp(argv[i], "--T") == 0 && i + 1 < argc) T_raw = static_cast<uint32_t>(atoi(argv[++i]));
        else if (strcmp(argv[i], "--iters") == 0 && i + 1 < argc) iters = atoi(argv[++i]);
        else if (strcmp(argv[i], "--no-int8") == 0) allow_int8 = false;
        else if (strcmp(argv[i], "--no-fp16") == 0) allow_fp16 = false;
        else if (strcmp(argv[i], "--force-int8") == 0) { allow_int8 = true; force_int8_unaccel = true; force_compute = true; }
        else if (strcmp(argv[i], "--gfx") == 0) { force_gfx = true; force_gles = false; force_compute = false; }
        else if (strcmp(argv[i], "--gles") == 0) { force_gles = true; force_gfx = false; force_compute = false; }
        else if (strcmp(argv[i], "--compute") == 0) { force_compute = true; force_gfx = false; force_gles = false; }
        else if (strcmp(argv[i], "--device-local") == 0) pure_dev_local = true;
        else if (strcmp(argv[i], "--low-prio") == 0 || strcmp(argv[i], "--smooth") == 0) low_priority = true;
        else if (strcmp(argv[i], "--profile") == 0) profile = true;
        else if (strcmp(argv[i], "--dump") == 0 && i + 1 < argc) dump_path = argv[++i];
        else if (argv[i][0] != '-') model_path = argv[i];
    }

    std::string diag;
    GpuTier tier = VkSenseVoiceRuntime::probe_gpu_tier(allow_int8, allow_fp16, force_int8_unaccel, &diag);
    bool use_gles = force_gles;
    bool use_gfx = !use_gles && (force_gfx || (!force_compute && tier != GpuTier::INT8_DOT));

    auto t0 = std::chrono::steady_clock::now();
    SenseVoiceModel model;
    WeightPackMode pack_mode = (use_gfx || use_gles) ? WeightPackMode::TEX_2D_RGBA8
        : (tier == GpuTier::INT8_DOT ? WeightPackMode::SSBO_INT8_DOT : WeightPackMode::SSBO_U8_32x64);
    if (!load_sensevoice_onnx(model_path, model, pack_mode)) {
        fprintf(stderr, "Failed to load ONNX model\n");
        return 1;
    }
    auto t1 = std::chrono::steady_clock::now();
    double parse_ms = std::chrono::duration<double, std::milli>(t1 - t0).count();

    SenseVoiceFrontend frontend(model.meta);
    SenseVoiceTokenizer tokenizer;
    bool has_tok = tokenizer.load(tokens_path);

    VkSenseVoiceRuntime comp_rt;
    VkGfxSenseVoiceRuntime gfx_rt;
    GlesSenseVoiceRuntime gles_rt;
    if (use_gles) {
        if (!gles_rt.init(model, 256, allow_fp16, low_priority)) {
            fprintf(stderr, "Failed to init OpenGL ES MRT4 runtime\n");
            return 1;
        }
        diag = gles_rt.tier_label();
    } else if (use_gfx) {
        if (!gfx_rt.init(model, 256, low_priority)) {
            fprintf(stderr, "Failed to init Vulkan GFX MRT4 runtime\n");
            return 1;
        }
        diag = gfx_rt.tier_label();
    } else {
        if (!comp_rt.init(model, 256, tier, pure_dev_local, low_priority)) {
            fprintf(stderr, "Failed to init Vulkan Compute runtime\n");
            return 1;
        }
        if (low_priority) diag = comp_rt.tier_label();
    }
    model.w_packed.clear(); model.w_packed.shrink_to_fit();
    model.params.clear(); model.params.shrink_to_fit();
    auto t2 = std::chrono::steady_clock::now();
    double vk_init_ms = std::chrono::duration<double, std::milli>(t2 - t1).count();

    const char* dev_name = use_gles ? gles_rt.device_name() : (use_gfx ? gfx_rt.device_name() : comp_rt.device_name());
    uint32_t V = use_gles ? gles_rt.vocab_size() : (use_gfx ? gfx_rt.vocab_size() : comp_rt.vocab_size());

    if (wav_path) {
        std::vector<float> pcm;
        if (!load_wav_16k_mono(wav_path, pcm)) {
            fprintf(stderr, "Failed to load WAV: %s\n", wav_path);
            return 1;
        }
        auto f0 = std::chrono::steady_clock::now();
        std::vector<float> feats;
        uint32_t T_wav = frontend.compute(pcm.data(), pcm.size(), feats);
        auto f1 = std::chrono::steady_clock::now();
        double fbank_ms = std::chrono::duration<double, std::milli>(f1 - f0).count();

        uint32_t lid = static_cast<uint32_t>(frontend.resolve_language(lang));
        uint32_t tn = static_cast<uint32_t>(frontend.resolve_text_norm(true));
        std::string text;
        auto r0 = std::chrono::steady_clock::now();
        if (use_gles) {
            std::vector<int32_t> ids;
            if (!gles_rt.run_argmax(feats.data(), T_wav, lid, tn, ids)) return 1;
            text = has_tok ? tokenizer.decode_ids(ids.data(), T_wav + 4) : "(no tokens.txt)";
        } else if (use_gfx) {
            std::vector<int32_t> ids;
            if (!gfx_rt.run_argmax(feats.data(), T_wav, lid, tn, ids, false, nullptr)) return 1;
            text = has_tok ? tokenizer.decode_ids(ids.data(), T_wav + 4) : "(no tokens.txt)";
        } else {
            std::vector<float> logits;
            if (!comp_rt.run(feats.data(), T_wav, lid, tn, logits, false, nullptr)) return 1;
            text = has_tok ? tokenizer.decode_ctc(logits.data(), T_wav + 4, V) : "(no tokens.txt)";
        }
        auto r1 = std::chrono::steady_clock::now();
        double infer_ms = std::chrono::duration<double, std::milli>(r1 - r0).count();

        printf("GPU [%s] %s | WAV=%.2fs (T_raw=%u) | load=%.1f ms, fbank=%.1f ms, infer=%.1f ms (RTF=%.4f)\n",
               dev_name, diag.c_str(),
               pcm.size() / 16000.0, T_wav, parse_ms + vk_init_ms, fbank_ms, infer_ms,
               (infer_ms / 1000.0) / (pcm.size() / 16000.0));
        printf("  TEXT: %s\n", text.c_str());
        return 0;
    }

    std::vector<float> x(T_raw * 560);
    for (uint32_t i = 0; i < T_raw * 560; i++) {
        x[i] = std::sin(i * 0.013f) * 0.5f;
    }

    std::vector<float> logits;
    std::vector<int32_t> ids;
    auto w0 = std::chrono::steady_clock::now();
    if (use_gles) {
        if (!gles_rt.run_argmax(x.data(), T_raw, 3, 14, ids)) return 1;
    } else if (use_gfx) {
        if (!gfx_rt.run_argmax(x.data(), T_raw, 3, 14, ids, false, nullptr)) return 1;
    } else {
        if (!comp_rt.run(x.data(), T_raw, 3, 14, logits, false, nullptr)) return 1;
    }
    auto w1 = std::chrono::steady_clock::now();
    double warmup_ms = std::chrono::duration<double, std::milli>(w1 - w0).count();

    uint32_t T_out = T_raw + 4;
    int argmax0 = 0, argmax_mid = 0;
    if (use_gles || use_gfx) {
        argmax0 = ids[0];
        argmax_mid = ids[T_out / 2];
    } else {
        for (uint32_t j = 1; j < V; j++) if (logits[j] > logits[argmax0]) argmax0 = j;
        size_t mid_off = (T_out / 2) * size_t(V);
        for (uint32_t j = 1; j < V; j++) if (logits[mid_off + j] > logits[mid_off + argmax_mid]) argmax_mid = j;
    }

    printf("GPU [%s] %s %s T_raw=%u (T_out=%u, ~%.1fs audio): parse=%.1f ms, gpu_init=%.1f ms (total_load=%.1f ms), warmup=%.1f ms\n",
           dev_name, diag.c_str(), use_gles ? "GLES_MRT4" : (use_gfx ? "GFX_MRT4" : (pure_dev_local ? "DEV_LOCAL" : "UNIFIED")),
           T_raw, T_out, T_raw * 0.06, parse_ms, vk_init_ms, parse_ms + vk_init_ms, warmup_ms);
    if (!use_gles && !use_gfx) {
        printf("  sample logits[0,0..2]=[%.3f,%.3f,%.3f] argmax(0)=%d argmax(mid)=%d\n",
               logits[0], logits[1], logits[2], argmax0, argmax_mid);
    } else {
        printf("  GPU argmax(0)=%d argmax(mid)=%d argmax(last)=%d\n", argmax0, argmax_mid, ids[T_out - 1]);
    }

    double total_ms = 0, min_ms = 1e9;
    for (int it = 0; it < iters; it++) {
        auto r0 = std::chrono::steady_clock::now();
        bool ok = use_gles ? gles_rt.run_argmax(x.data(), T_raw, 3, 14, ids)
            : (use_gfx ? gfx_rt.run_argmax(x.data(), T_raw, 3, 14, ids, false, nullptr)
                       : comp_rt.run(x.data(), T_raw, 3, 14, logits, false, nullptr));
        if (!ok) return 1;
        auto r1 = std::chrono::steady_clock::now();
        double ms = std::chrono::duration<double, std::milli>(r1 - r0).count();
        total_ms += ms;
        if (ms < min_ms) min_ms = ms;
    }
    printf("  -> avg=%.1f ms, min=%.1f ms (RTF=%.4f)\n",
           total_ms / iters, min_ms, (min_ms / 1000.0) / (T_raw * 0.06));

    if (profile && !use_gles) {
        ProfileBreakdown pb{};
        bool ok = use_gfx
            ? gfx_rt.run_argmax(x.data(), T_raw, 3, 14, ids, true, &pb)
            : comp_rt.run(x.data(), T_raw, 3, 14, logits, true, &pb);
        if (ok) {
            printf("  GPU Timestamp Breakdown (total=%.2f ms):\n", pb.total_gpu_ms);
            printf("    embed=%.2f ms | layernorm=%.2f ms | qkv=%.2f ms | mha_qk=%.2f ms | mha_pv=%.2f ms\n",
                   pb.embed_ms, pb.layernorm_ms, pb.qlinear_qkv_ms, pb.mha_qk_ms, pb.mha_pv_ms);
            printf("    fsmn=%.2f ms  | linear_out=%.2f ms | ff1=%.2f ms | ff2=%.2f ms | ctc=%.2f ms\n",
                   pb.fsmn_ms, pb.qlinear_out_ms, pb.qlinear_ff1_ms, pb.qlinear_ff2_ms, pb.ctc_ms);
        }
    }

    if (dump_path) {
        if (use_gfx) {
            if (!gfx_rt.run(x.data(), T_raw, 3, 14, logits, false, nullptr)) return 1;
        }
        FILE* f = fopen(dump_path, "wb");
        if (f) {
            fwrite(logits.data(), sizeof(float), logits.size(), f);
            fclose(f);
            printf("  Dumped %zu floats to %s\n", logits.size(), dump_path);
        }
    }

    return 0;
}
