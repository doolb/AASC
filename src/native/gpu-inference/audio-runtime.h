#pragma once
#include "fbank.h"
#include "gles_runtime.h"
#include "vk_gfx_runtime.h"
#include "vk_runtime.h"
#include "vp_gles_runtime.h"
#include "vp_vk_runtime.h"
#include "voiceprint-mrt.h"
#include <memory>
#include <string>
#include <vector>

// 正式接口统一管理模型与GPU资源，Android JNI和桌面进程共用相同生命周期。
namespace aasc_gpu {
class AsrRuntime {
public:
    bool load(const std::string& model, const std::string& tokens, const std::string& backend, bool smooth);
    std::string recognize(const float* samples, size_t count, const std::string& language, bool itn = true);
    std::string device, backend;
private:
    SenseVoiceTokenizer tokenizer_;
    std::unique_ptr<SenseVoiceFrontend> frontend_;
    VkSenseVoiceRuntime compute_;
    VkGfxSenseVoiceRuntime graphics_;
    GlesSenseVoiceRuntime gl_;
    uint32_t vocab_ = 0;
};

class VoiceprintRuntime {
public:
    bool load(const std::string& model, const std::string& backend, bool smooth);
    std::vector<float> extract(const float* samples, size_t count);
    std::string device, backend;
private:
    VoiceprintFrontend frontend_;
    VpGlesRuntime gl_;
    VpVkRuntime compute_;
    VoiceprintMrt graphics_;
};
}
