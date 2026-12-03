#pragma once
#include "qwen35_loader.h"
#include <vector>

// Clean FP32 CPU reference runtime for Qwen3.5 0.8B (Gated DeltaNet + Full GQA Hybrid).
// Used for bit-accurate verification of Vulkan Compute shaders and Linux CPU baseline benchmarking.
class Qwen35CpuRuntime {
public:
    bool init(const Qwen35Model& model, int max_seq = 512, int num_threads = 2);
    void reset_state();

    // Forward pass for `seq_len` tokens starting at `pos`.
    // Returns argmax next token ID, and optionally copies all 248320 logits of the last token.
    int forward(const std::vector<int>& token_ids, int start_pos, std::vector<float>* out_logits = nullptr);

private:
    const Qwen35Model* model_ = nullptr;
    int max_seq_ = 512;
    int num_threads_ = 2;

    // Persistent states across decode steps
    std::vector<std::vector<float>> la_conv_state_; // [18][6144 * 3]
    std::vector<std::vector<float>> la_rnn_state_;  // [18][16 * 128 * 128]
    std::vector<std::vector<float>> fa_k_cache_;    // [6][max_seq * 2 * 256]
    std::vector<std::vector<float>> fa_v_cache_;    // [6][max_seq * 2 * 256]

    void q4_matmul(const Q4Linear& W, const float* X, int L, float* Y, bool add_res = false) const;
};
