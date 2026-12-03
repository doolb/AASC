#include "audio-runtime.h"
#include <algorithm>
#include <cmath>
#include <stdexcept>

namespace aasc_gpu {
bool AsrRuntime::load(const std::string& model_path, const std::string& tokens,
                      const std::string& selected, bool smooth) {
    backend = selected;
    if (!tokenizer_.load(tokens)) return false;
    SenseVoiceModel model;
    const bool compute = selected == "vulkan-compute-fp32";
    const auto pack = compute ? WeightPackMode::SSBO_U8_32x64 : WeightPackMode::TEX_2D_RGBA8;
    if (!load_sensevoice_onnx(model_path, model, pack)) return false;
    frontend_ = std::make_unique<SenseVoiceFrontend>(model.meta);
    if (selected == "opengl-mrt4-fp16") {
        if (!gl_.init(model, 256, true, smooth)) return false;
        if (gl_.tier_label().find("FP16") == std::string::npos) return false;
        device = gl_.device_name(); vocab_ = gl_.vocab_size();
        return true;
    }
    if (selected == "vulkan-mrt4-fp16") {
        if (!graphics_.init(model, 256, smooth)) return false;
        device = graphics_.device_name(); vocab_ = graphics_.vocab_size();
        return true;
    }
    if (compute) {
        if (!compute_.init(model, 256, GpuTier::FP32, false, smooth)) return false;
        device = compute_.device_name(); vocab_ = compute_.vocab_size();
        return true;
    }
    return false;
}

std::string AsrRuntime::recognize(const float* samples, size_t count, const std::string& language, bool itn) {
    if (!frontend_) throw std::runtime_error("GPU ASR未加载");
    if (count == 0) return "";
    // 长输入按完整音频窗口处理，避免单次分配无界的注意力矩阵。
    constexpr size_t limit = 16000 * 20;
    std::string result;
    for (size_t offset = 0; offset < count; offset += limit) {
        std::vector<float> features;
        const uint32_t frames = frontend_->compute(samples + offset, std::min(limit, count - offset), features);
        if (frames == 0) continue;
        const auto lang = frontend_->resolve_language(language);
        const auto norm = frontend_->resolve_text_norm(itn);
        std::string text;
        if (backend == "vulkan-compute-fp32") {
            std::vector<float> logits;
            if (!compute_.run(features.data(), frames, lang, norm, logits, false, nullptr))
                throw std::runtime_error("Vulkan ASR执行失败");
            text = tokenizer_.decode_ctc(logits.data(), frames + 4, vocab_);
        } else {
            std::vector<int32_t> ids;
            const bool ok = backend == "opengl-mrt4-fp16"
                ? gl_.run_argmax(features.data(), frames, lang, norm, ids)
                : graphics_.run_argmax(features.data(), frames, lang, norm, ids, false, nullptr);
            if (!ok) throw std::runtime_error("MRT4 ASR执行失败");
            text = tokenizer_.decode_ids(ids.data(), frames + 4);
        }
        result += text;
    }
    return result;
}

bool VoiceprintRuntime::load(const std::string& model_path, const std::string& selected, bool smooth) {
    backend = selected;
    Eres2NetModel model;
    if (!load_eres2net_onnx(model_path, model)) return false;
    if (selected == "opengl-mrt4-fp16") {
        if (!gl_.init(model, 400, true, smooth)) return false;
        if (gl_.tier_label().find("FP16") == std::string::npos) return false;
        device = gl_.device_name();
        return true;
    }
    if (selected == "vulkan-compute-fp32") {
        if (!compute_.init(model, 400, false)) return false;
        device = compute_.device_name();
        return true;
    }
    if (selected == "vulkan-mrt4-fp16") {
        if (!graphics_.load(model, smooth)) return false;
        device = graphics_.device();
        return true;
    }
    return false;
}

std::vector<float> VoiceprintRuntime::extract(const float* samples, size_t count) {
    if (count < 400) throw std::runtime_error("声纹音频过短");
    if (count > 16000 * 120) throw std::runtime_error("声纹音频超过120秒");
    std::vector<float> result(512, 0);
    // 对长注册音频分窗聚合，保证MRT纹理和临时特征容量有界。
    constexpr size_t window = 16000 * 5;
    double total = 0;
    for (size_t offset = 0; offset < count; offset += window) {
        const size_t length = std::min(window, count - offset);
        if (length < 400) break;
        std::vector<float> features, embedding;
        const auto frames = frontend_.compute(samples + offset, length, features);
        bool ok = false;
        if (backend == "opengl-mrt4-fp16") ok = gl_.run(features.data(), frames, embedding);
        if (backend == "vulkan-compute-fp32") ok = compute_.run(features.data(), frames, embedding);
        if (backend == "vulkan-mrt4-fp16") ok = graphics_.run(features.data(), frames, embedding);
        if (!ok || embedding.size() != 512) throw std::runtime_error("GPU声纹提取失败");
        for (size_t i = 0; i < 512; ++i) result[i] += embedding[i] * length;
        total += length;
    }
    for (auto& value : result) value /= total;
    double norm = 0;
    for (const float value : result) { if (!std::isfinite(value)) throw std::runtime_error("声纹向量无效"); norm += value * value; }
    if (!(norm > 0)) throw std::runtime_error("声纹向量为空");
    return result;
}
}
