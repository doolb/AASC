#pragma once
#include <cstdint>
#include <string>
#include <vector>

struct TensorView {
    std::string name;
    std::vector<int64_t> dims;
    int32_t data_type = 0; // 1=FLOAT, 2=UINT8, 6=INT32, 7=INT64
    const uint8_t* raw_ptr = nullptr;
    size_t raw_size = 0;
    std::vector<float> float_data;
    std::vector<int32_t> int32_data;

    float scalar_float() const;
    uint8_t scalar_uint8() const;
    const float* as_float_ptr() const;
    const uint8_t* as_uint8_ptr() const;
    size_t numel() const;
};

struct LayerNormDesc {
    uint32_t D = 0;
    uint32_t gamma_off = 0; // float offset in params
    uint32_t beta_off = 0;
    float eps = 1e-5f;
};

struct QLinearDesc {
    uint32_t K = 0;
    uint32_t N = 0;
    uint32_t N4 = 0;
    uint32_t w_off = 0;       // uvec4 offset (Compute SSBO) or RGBA8 texel offset (GFX 2D texture)
    uint32_t tex_idx = 0;     // 0..280 index into 2D weight texture array (GFX MRT4 path)
    uint32_t bias_off = 0;    // float offset in params (always 4-float aligned)
    uint32_t col_sum_off = 0; // float offset in params (INT8 dot: sum_k (w_u8[k,n] - 128))
    float scale255 = 0.0f;    // 255.0f * w_scale (FP32/FP16 path)
    float zp_norm = 0.0f;     // float(w_zp) / 255.0f (FP32/FP16 path)
    float w_scale = 0.0f;     // raw w_scale (INT8 dot path)
    float w_zp_shift = 0.0f;  // -float(int(w_zp) - 128) (INT8 dot path)
};

struct WeightTexDesc {
    uint32_t width = 0;     // N4
    uint32_t height = 0;    // K
    uint32_t texel_off = 0; // uint32 offset into w_packed
};

enum class WeightPackMode {
    SSBO_U8_32x64 = 0, // Classic Compute FP32/FP16 uvec4[K/4, N4]
    SSBO_INT8_DOT = 1, // Compute OpSDot 4x8-bit packed signed int8
    TEX_2D_RGBA8  = 2, // Graphics MRT4 per-layer exact (N4, K) RGBA8 2D textures
};

struct SanmLayerDesc {
    LayerNormDesc norm1;
    QLinearDesc qkv;
    uint32_t fsmn_w_off = 0; // float offset in params (512 * 11)
    QLinearDesc out;
    bool has_attn_residual = true;
    LayerNormDesc norm2;
    QLinearDesc ff1;
    QLinearDesc ff2;
};

struct SenseVoiceMetadata {
    int32_t lfr_window_size = 7;
    int32_t lfr_window_shift = 6;
    int32_t normalize_samples = 0;
    std::vector<float> neg_mean;
    std::vector<float> inv_stddev;
    int32_t lang_auto = 0;
    int32_t lang_zh = 3;
    int32_t lang_en = 4;
    int32_t lang_yue = 7;
    int32_t lang_ja = 11;
    int32_t lang_ko = 12;
    int32_t with_itn = 14;
    int32_t without_itn = 15;
};

struct SenseVoiceModel {
    SenseVoiceMetadata meta;
    uint32_t embed_off = 0; // float offset in params (16 * 560)
    std::vector<SanmLayerDesc> encoders;    // 50 layers: encoders0.0 + encoders.0..48
    LayerNormDesc after_norm;
    std::vector<SanmLayerDesc> tp_encoders; // 20 layers: tp_encoders.0..19
    LayerNormDesc tp_norm;
    QLinearDesc ctc_lo;

    // Packed buffers ready for GPU upload
    // w_packed: uint32_t array (each uvec4 = 4 uint32_t = 16 uint8 weights)
    std::vector<uint32_t> w_packed;
    std::vector<WeightTexDesc> w_tex_descs; // populated when WeightPackMode::TEX_2D_RGBA8
    std::vector<float> params;
};

bool load_sensevoice_onnx(const std::string& path, SenseVoiceModel& model, WeightPackMode pack_mode);
inline bool load_sensevoice_onnx(const std::string& path, SenseVoiceModel& model, bool pack_for_int8_dot = false) {
    return load_sensevoice_onnx(path, model, pack_for_int8_dot ? WeightPackMode::SSBO_INT8_DOT : WeightPackMode::SSBO_U8_32x64);
}
