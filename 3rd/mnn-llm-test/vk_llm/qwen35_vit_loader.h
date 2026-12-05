#pragma once
#include <cstdint>
#include <string>
#include <vector>

// Qwen3.5 ViT (visual.mnn) 量化线性层描述
struct VitQ4Linear {
    int in_c = 0;
    int out_c = 0;
    int block_size = 128;        // 128 或 64
    uint64_t q4_off = 0;         // visual.mnn.weight 内字节偏移（已跳过 22B IDST 头）
    uint64_t q4_bytes = 0;       // out_c * in_c / 2
    uint64_t alpha_off = 0;      // [offset, scale] 字节偏移
    uint64_t alpha_bytes = 0;    // out_c * (in_c / block_size) * (alpha_fp16 ? 4 : 8)
    uint64_t bias_off = 0;       // FP32 bias 字节偏移
    uint64_t bias_bytes = 0;     // out_c * 4
    bool alpha_fp16 = false;
    int q_a_min = -8;            // MNN IDST 量化最小值（默认 -8）
};

struct VitLayerNorm {
    int dim = 0;
    float eps = 1e-6f;
    std::vector<float> gamma;
    std::vector<float> beta;
};

struct VitBlock {
    VitLayerNorm norm1;
    VitQ4Linear q_proj;
    VitQ4Linear k_proj;
    VitQ4Linear v_proj;
    VitQ4Linear o_proj;
    VitLayerNorm norm2;
    VitQ4Linear fc1;
    VitQ4Linear fc2;
};

struct Qwen35VitModel {
    static constexpr int kNumBlocks = 12;
    static constexpr int kDim = 768;
    static constexpr int kNumHeads = 12;
    static constexpr int kHeadDim = 64;
    static constexpr int kMlpDim = 3072;
    static constexpr int kOutDim = 1024;
    static constexpr int kPosGrid = 48; // 48x48 = 2304

    VitQ4Linear patch_embed;          // 1536 -> 768
    std::vector<float> pos_embed;     // [2304 * 768]
    std::vector<float> inv_freq;      // [16]
    VitBlock blocks[kNumBlocks];
    VitLayerNorm merger_norm;         // 768
    VitQ4Linear merger_fc1;           // 3072 -> 3072
    VitQ4Linear merger_fc2;           // 3072 -> 1024

    // mmap 后的 visual.mnn.weight 原始缓冲
    const uint8_t* weight_base = nullptr;
    size_t weight_size = 0;
    int weight_fd = -1;

    ~Qwen35VitModel();
    bool load(const std::string& model_dir);
    void unload();
};
