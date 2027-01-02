#include "qwen35_loader.h"
#include "qwen35_cpu.h"
#include "qwen35_vk.h"
#include "qwen35_gles.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <type_traits>
#include <vector>

static double cosine_sim(const std::vector<float>& a, const std::vector<float>& b) {
    double dot = 0, na = 0, nb = 0;
    for (size_t i = 0; i < a.size(); i++) {
        dot += double(a[i]) * b[i];
        na += double(a[i]) * a[i];
        nb += double(b[i]) * b[i];
    }
    return dot / (std::sqrt(na) * std::sqrt(nb) + 1e-12);
}

static void print_peak_rss() {
    FILE* f = fopen("/proc/self/status", "r");
    if (!f) return;
    char line[256];
    long hwm = 0, rss = 0;
    while (fgets(line, sizeof(line), f)) {
        if (strncmp(line, "VmHWM:", 6) == 0) hwm = strtol(line + 6, nullptr, 10);
        else if (strncmp(line, "VmRSS:", 6) == 0) rss = strtol(line + 6, nullptr, 10);
    }
    fclose(f);
    if (hwm > 0) printf("Memory: VmRSS=%.1f MB, Peak VmHWM=%.1f MB\n", rss / 1024.0, hwm / 1024.0);
}

template <typename GpuRt>
static int run_verify(const char* label, Qwen35Model& model, const Qwen35Tokenizer& tok,
                      const std::vector<int>& prompt_ids, int cpu_threads) {
    Qwen35CpuRuntime cpu;
    cpu.init(model, 512, cpu_threads);
    GpuRt gpu;
    if (!gpu.init(model, 512, 128)) { fprintf(stderr, "%s init failed\n", label); return 1; }

    printf("\n=== Numerical Verification: %s [%s | %s] vs CPU FP32 ===\n", label, gpu.device_name(), gpu.kernel_name());
    std::vector<float> cpu_logits, gpu_logits;
    int c0 = cpu.forward(prompt_ids, 0, &cpu_logits);
    int g0 = gpu.forward(prompt_ids, 0, &gpu_logits);
    printf("Prefill (%zu tok): CPU=%d (%s) | GPU=%d (%s) | logit cos=%.7f\n",
           prompt_ids.size(), c0, tok.decode_token(c0).c_str(), g0, tok.decode_token(g0).c_str(),
           cosine_sim(cpu_logits, gpu_logits));

    // 同时验证 GPU Penalty + Top-20 与 CPU 参考完全一致
    if constexpr (std::is_same_v<GpuRt, Qwen35VkRuntime>) {
        std::vector<Qwen35PenaltyEntry> pens = {{g0, 2}, {prompt_ids[0], 1}};
        std::vector<Qwen35TopKCandidate> gpu_top;
        std::vector<float> raw_logits;
        gpu.reset_state();
        if (gpu.forward_sample(prompt_ids, 0, 20, &pens, 1.1f, 1.0f, 0.15f, gpu_top, &raw_logits)) {
            std::vector<std::pair<float, int>> cpu_top;
            cpu_top.reserve(raw_logits.size());
            for (int i = 0; i < int(raw_logits.size()); ++i) {
                float s = raw_logits[i];
                for (const auto& pe : pens) {
                    if (pe.token_id == i) {
                        s = (s > 0.0f) ? (s / 1.1f) : (s * 1.1f);
                        s -= 1.0f + 0.15f * float(pe.count);
                    }
                }
                cpu_top.push_back({s, i});
            }
            std::partial_sort(cpu_top.begin(), cpu_top.begin() + 20, cpu_top.end(),
                              [](const auto& a, const auto& b) { return a.first != b.first ? a.first > b.first : a.second < b.second; });
            int top_match = 0;
            for (int i = 0; i < 20; ++i) {
                if (gpu_top[i].id == cpu_top[i].second && std::fabs(gpu_top[i].score - cpu_top[i].first) < 1e-4f) top_match++;
            }
            printf("GPU Penalty+Top20 exact match vs CPU: %d / 20\n", top_match);
        }
    }

    int pos = static_cast<int>(prompt_ids.size());
    int matches = (c0 == g0) ? 1 : 0;
    int cur = c0;
    for (int step = 1; step < 6; step++) {
        int ci = cpu.forward({cur}, pos, &cpu_logits);
        int gi = gpu.forward({cur}, pos, &gpu_logits);
        if (ci == gi) matches++;
        printf("Decode step %d: CPU=%d (%s) | GPU=%d (%s) | logit cos=%.7f\n",
               step, ci, tok.decode_token(ci).c_str(), gi, tok.decode_token(gi).c_str(),
               cosine_sim(cpu_logits, gpu_logits));
        cur = ci;
        pos++;
    }
    printf("Exact token matches: %d / 6\n\n", matches);
    print_peak_rss();
    return 0;
}

template <typename GpuRt>
static int run_gpu_bench(const char* label, Qwen35Model& model, const Qwen35Tokenizer& tok,
                         const std::vector<int>& prompt_ids, bool bench_64_32, int max_tokens) {
    auto ti0 = std::chrono::steady_clock::now();
    GpuRt gpu;
    if (!gpu.init(model, 512, 128)) { fprintf(stderr, "%s init failed\n", label); return 1; }
    double gpu_init_ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - ti0).count();
    printf("%s [%s | %s] init + upload 449MB weights in %.1f ms\n", label, gpu.device_name(), gpu.kernel_name(), gpu_init_ms);

    // Warmup 1 token
    gpu.forward({prompt_ids[0]}, 0);
    gpu.reset_state();

    if (bench_64_32) {
        std::vector<int> p64(64);
        for (int i = 0; i < 64; i++) p64[i] = prompt_ids[i % prompt_ids.size()];
        auto tp0 = std::chrono::steady_clock::now();
        int next_id = gpu.forward(p64, 0);
        double pref_ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - tp0).count();
        int pos = 64;
        auto td0 = std::chrono::steady_clock::now();
        for (int step = 0; step < 32; step++) {
            next_id = gpu.forward({next_id}, pos++);
        }
        double dec_ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - td0).count();
        printf("BENCH [64 prefill + 32 decode] %s [%s]:\n", label, gpu.device_name());
        printf("  Prefill 64 tok: %.1f ms (%.2f tok/s)\n", pref_ms, 64.0 * 1000.0 / pref_ms);
        printf("  Decode  32 tok: %.1f ms (%.2f tok/s, %.1f ms/tok)\n", dec_ms, 32.0 * 1000.0 / dec_ms, dec_ms / 32.0);
        gpu.reset_state();
    }

    printf("\n=== %s Generation (prompt=%zu tokens, max=%d) ===\n", label, prompt_ids.size(), max_tokens);
    auto tp0 = std::chrono::steady_clock::now();
    int next_id = gpu.forward(prompt_ids, 0);
    double pref_ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - tp0).count();

    printf("<think>\n%s", tok.decode_token(next_id).c_str());
    fflush(stdout);
    int pos = static_cast<int>(prompt_ids.size());
    int gen_n = 0;
    auto td0 = std::chrono::steady_clock::now();
    for (int step = 1; step < max_tokens; step++) {
        next_id = gpu.forward({next_id}, pos++);
        gen_n++;
        if (next_id == tok.im_end_id || next_id == tok.endo_id) break;
        printf("%s", tok.decode_token(next_id).c_str());
        fflush(stdout);
    }
    double dec_ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - td0).count();
    printf("\n\n[%s] Prefill %zu tok: %.1f ms (%.2f tok/s) | Decode %d tok: %.1f ms (%.2f tok/s, %.1f ms/tok)\n",
           label, prompt_ids.size(), pref_ms, prompt_ids.size() * 1000.0 / pref_ms,
           gen_n, dec_ms, gen_n > 0 ? gen_n * 1000.0 / dec_ms : 0.0, gen_n > 0 ? dec_ms / gen_n : 0.0);
    print_peak_rss();
    return 0;
}

int main(int argc, char** argv) {
    std::string model_dir = "/mnt/AASC/3rd/mnn-llm-test/build/generated/model-assets/model";
    std::string user_prompt = "你好，1+1等于几？请用简短中文回答。";
    int max_tokens = 32;
    int cpu_threads = 2;
    bool run_cpu = false;
    bool run_vk = true;
    bool run_gles = false;
    bool verify = false;
    bool bench_64_32 = false;

    for (int i = 1; i < argc; i++) {
        if (strcmp(argv[i], "--model") == 0 && i + 1 < argc) model_dir = argv[++i];
        else if (strcmp(argv[i], "--prompt") == 0 && i + 1 < argc) user_prompt = argv[++i];
        else if (strcmp(argv[i], "--max-tokens") == 0 && i + 1 < argc) max_tokens = atoi(argv[++i]);
        else if (strcmp(argv[i], "--threads") == 0 && i + 1 < argc) cpu_threads = atoi(argv[++i]);
        else if (strcmp(argv[i], "--cpu") == 0) { run_cpu = true; run_vk = false; run_gles = false; }
        else if (strcmp(argv[i], "--vulkan") == 0) { run_vk = true; run_gles = false; }
        else if (strcmp(argv[i], "--gles") == 0) { run_gles = true; run_vk = false; }
        else if (strcmp(argv[i], "--verify") == 0) { verify = true; }
        else if (strcmp(argv[i], "--bench64") == 0) { bench_64_32 = true; }
        else if (strcmp(argv[i], "--kernel") == 0 && i + 1 < argc) { setenv("AASC_LLM_KERNEL", argv[++i], 1); }
    }

    auto t0 = std::chrono::steady_clock::now();
    Qwen35Model model;
    if (!model.load(model_dir)) return 1;
    Qwen35Tokenizer tok;
    if (!tok.load(model_dir + "/tokenizer.txt")) return 1;
    double parse_ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
    printf("Model parsed in %.1f ms (24 layers: 18 DeltaNet + 6 Full GQA, vocab=%d)\n", parse_ms, Qwen35Model::VOCAB);

    std::string full_prompt = "<|im_start|>user\n" + user_prompt + "<|im_end|>\n<|im_start|>assistant\n<think>\n";
    auto prompt_ids = tok.encode(full_prompt);

    if (verify) {
        if (run_gles) return run_verify<Qwen35GlesRuntime>("OpenGL MRT4-FP16", model, tok, prompt_ids, cpu_threads);
        return run_verify<Qwen35VkRuntime>("Vulkan Compute", model, tok, prompt_ids, cpu_threads);
    }

    if (run_gles) {
        return run_gpu_bench<Qwen35GlesRuntime>("OpenGL MRT4-FP16", model, tok, prompt_ids, bench_64_32, max_tokens);
    }

    if (run_vk) {
        return run_gpu_bench<Qwen35VkRuntime>("Vulkan Compute", model, tok, prompt_ids, bench_64_32, max_tokens);
    }

    if (run_cpu) {
        Qwen35CpuRuntime cpu;
        cpu.init(model, 512, cpu_threads);
        printf("\n=== CPU (%d threads) Generation (prompt=%zu tokens, max=%d) ===\n", cpu_threads, prompt_ids.size(), max_tokens);
        auto tp0 = std::chrono::steady_clock::now();
        int next_id = cpu.forward(prompt_ids, 0);
        double pref_ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - tp0).count();
        printf("<think>\n%s", tok.decode_token(next_id).c_str());
        fflush(stdout);
        int pos = static_cast<int>(prompt_ids.size());
        int gen_n = 0;
        auto td0 = std::chrono::steady_clock::now();
        for (int step = 1; step < max_tokens; step++) {
            next_id = cpu.forward({next_id}, pos++);
            gen_n++;
            if (next_id == tok.im_end_id || next_id == tok.endo_id) break;
            printf("%s", tok.decode_token(next_id).c_str());
            fflush(stdout);
        }
        double dec_ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - td0).count();
        printf("\n\n[CPU %dT] Prefill %zu tok: %.1f ms (%.2f tok/s) | Decode %d tok: %.1f ms (%.2f tok/s, %.1f ms/tok)\n",
               cpu_threads, prompt_ids.size(), pref_ms, prompt_ids.size() * 1000.0 / pref_ms,
               gen_n, dec_ms, gen_n > 0 ? gen_n * 1000.0 / dec_ms : 0.0, gen_n > 0 ? dec_ms / gen_n : 0.0);
        print_peak_rss();
    }
    return 0;
}
