#pragma once
#include <cstdint>
#include <string>
#include <unordered_map>
#include <vector>

struct Q4Linear {
    int in_c = 0;
    int out_c = 0;
    uint64_t q4_off = 0;     // byte offset in llm.mnn.weight (past IDST header)
    uint64_t q4_bytes = 0;   // out_c * in_c / 2
    uint64_t alpha_off = 0;  // byte offset in llm.mnn.weight for float32 [offset, scale] pairs
    uint64_t alpha_bytes = 0;// out_c * (in_c / 64) * 2 * 4
};

struct Qwen35Layer {
    int index = 0;
    bool is_full_attn = false; // true for layers 3, 7, 11, 15, 19, 23; false for 18 DeltaNet layers

    std::vector<float> input_norm;      // [1024]
    std::vector<float> post_attn_norm;  // [1024]

    // Gated DeltaNet (LinearAttention) weights (18 layers)
    Q4Linear in_proj_qkv;               // 1024 -> 6144
    Q4Linear in_proj_a;                 // 1024 -> 16
    Q4Linear in_proj_b;                 // 1024 -> 16
    Q4Linear in_proj_z;                 // 1024 -> 2048
    Q4Linear out_proj;                  // 2048 -> 1024
    std::vector<float> conv1d_w;        // [6144 * 4]
    std::vector<float> neg_A;           // [16] = -exp(A_log)
    std::vector<float> dt_bias;         // [16]
    std::vector<float> la_norm;         // [128] (per-head RMSNorm)

    // Full GQA Attention weights (6 layers)
    Q4Linear q_proj;                    // 1024 -> 4096 (8 heads x 256 Q + 256 Gate)
    Q4Linear k_proj;                    // 1024 -> 512  (2 heads x 256)
    Q4Linear v_proj;                    // 1024 -> 512  (2 heads x 256)
    Q4Linear o_proj;                    // 2048 -> 1024
    std::vector<float> q_norm;          // [256]
    std::vector<float> k_norm;          // [256]

    // SwiGLU MLP (all 24 layers)
    Q4Linear gate_proj;                 // 1024 -> 3584
    Q4Linear up_proj;                   // 1024 -> 3584
    Q4Linear down_proj;                 // 3584 -> 1024
};

class Qwen35Model {
public:
    static constexpr int HIDDEN = 1024;
    static constexpr int INTER = 3584;
    static constexpr int NUM_LAYERS = 24;
    static constexpr int VOCAB = 248320;
    static constexpr int GROUP_SIZE = 64;

    // DeltaNet params
    static constexpr int LA_HEADS = 16;
    static constexpr int LA_HEAD_DIM = 128;
    static constexpr int LA_QKV_DIM = 6144;
    static constexpr int LA_CONV_K = 4;

    // Full GQA params
    static constexpr int FA_Q_HEADS = 8;
    static constexpr int FA_KV_HEADS = 2;
    static constexpr int FA_HEAD_DIM = 256;
    static constexpr int FA_ROPE_DIM = 64;

    Qwen35Model() = default;
    ~Qwen35Model();
    Qwen35Model(const Qwen35Model&) = delete;
    Qwen35Model& operator=(const Qwen35Model&) = delete;

    bool load(const std::string& model_dir);
    void close();

    const uint8_t* weight_base() const { return mapped_; }
    size_t weight_size() const { return mapped_size_; }

    // Dequantize one embedding row [1024] from tied lm_head INT4 weights
    void embed_token(int token_id, float* out_1024) const;

    std::vector<Qwen35Layer> layers;
    std::vector<float> final_norm;      // [1024]
    Q4Linear lm_head;                   // 1024 -> 248320
    float rope_inv_freq[FA_ROPE_DIM / 2];

private:
    int fd_ = -1;
    uint8_t* mapped_ = nullptr;
    size_t mapped_size_ = 0;
};

class Qwen35Tokenizer {
public:
    bool load(const std::string& path);
    std::vector<int> encode(const std::string& text) const;
    std::string decode_token(int id) const;
    std::string decode(const std::vector<int>& ids) const;

    int im_start_id = 248045;
    int im_end_id = 248046;
    int endo_id = 248044;
    int think_start_id = 248068;
    int think_end_id = 248069;

private:
    std::vector<std::string> id_to_str_;
    std::unordered_map<std::string, int> str_to_id_;
    std::unordered_map<std::string, int> special_to_id_;
    size_t max_tok_len_ = 0;
};
