#pragma once
#include <cstdint>
#include <cstring>
#include <string>
#include <unordered_map>
#include <vector>

// 将 IEEE 754 半精度浮点(FP16)解码为单精度浮点(FP32)，供 FP16 scale 模型读取
inline float q4_f16_to_f32(uint16_t h) {
    uint32_t s = static_cast<uint32_t>(h & 0x8000u) << 16;
    uint32_t e = (h >> 10) & 0x1Fu;
    uint32_t m = h & 0x03FFu;
    uint32_t bits = 0;
    if (e == 0) {
        if (m == 0) {
            bits = s;
        } else {
            e = 1;
            while ((m & 0x0400u) == 0) { m <<= 1; e--; }
            m &= 0x03FFu;
            bits = s | ((e + 127 - 15) << 23) | (m << 13);
        }
    } else if (e == 31) {
        bits = s | 0x7F800000u | (m << 13);
    } else {
        bits = s | ((e + 127 - 15) << 23) | (m << 13);
    }
    float out = 0.0f;
    std::memcpy(&out, &bits, sizeof(out));
    return out;
}

struct Q4Linear {
    int in_c = 0;
    int out_c = 0;
    uint64_t q4_off = 0;       // llm.mnn.weight 内字节偏移（跳过 IDST 头）
    uint64_t q4_bytes = 0;     // out_c * in_c / 2
    uint64_t alpha_off = 0;    // llm.mnn.weight 内 alpha [offset, scale] 字节偏移
    uint64_t alpha_bytes = 0;  // out_c * (in_c / 64) * (alpha_fp16 ? 4 : 8)
    const uint8_t* q4_data = nullptr;    // 优先直接指针（mmap 零拷贝或拼接缓冲）
    const uint8_t* alpha_data = nullptr; // 优先直接指针（mmap 零拷贝或拼接缓冲）
    bool alpha_fp16 = false;   // true: FP16 [offset, scale] (4B/group); false: FP32 (8B/group)

    inline const uint8_t* q4_ptr(const uint8_t* base) const {
        return q4_data ? q4_data : (base + q4_off);
    }

    inline void read_alpha(const uint8_t* base, size_t group_idx, float& offset, float& scale) const {
        const uint8_t* raw = alpha_data ? alpha_data : (base + alpha_off);
        if (alpha_fp16) {
            const uint16_t* p = reinterpret_cast<const uint16_t*>(raw) + group_idx * 2;
            offset = q4_f16_to_f32(p[0]);
            scale = q4_f16_to_f32(p[1]);
        } else {
            const float* p = reinterpret_cast<const float*>(raw) + group_idx * 2;
            offset = p[0];
            scale = p[1];
        }
    }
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
    Q4Linear q_proj;                    // 合并后统一为 1024 -> 4096 (8 heads x [256 Q, 256 Gate])
    Q4Linear q_gate_proj;               // MNN 3.6.1 拆分图临时承载 1024 -> 2048 Gate 权重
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
    // MNN 3.6.1 拆分 q_proj/q_gate_proj 交错合并后的本地只读权重存储
    std::vector<uint8_t> fused_qg_storage_;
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
