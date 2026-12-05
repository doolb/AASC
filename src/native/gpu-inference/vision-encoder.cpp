#include "vision-encoder.h"
#include "vision-attention.h"
#include "vision-layout.h"
#include "qwen35_vit_loader.h"
#include "qwen35_vit_vk.h"
#include <MNN/expr/ExprCreator.hpp>
#include <core/TensorUtils.hpp>
#include <core/Backend.hpp>
#include <cv/cv.hpp>
#include <nlohmann/json.hpp>
#include <fstream>
#include <cmath>
#include <dlfcn.h>
#include <iterator>
#include <memory>
#include <set>
#include <stdexcept>

using namespace MNN;
using namespace MNN::Express;
namespace aasc_gpu {
namespace {
// MNN 固定版本的 stb_image 未启用 WebP；按内容检测并借助系统解码库读取原图。
VARP readImage(const std::string& file) {
    std::ifstream stream(file, std::ios::binary);
    std::vector<uint8_t> bytes((std::istreambuf_iterator<char>(stream)), {});
    if (bytes.size() < 12 || std::string(bytes.begin(), bytes.begin() + 4) != "RIFF"
        || std::string(bytes.begin() + 8, bytes.begin() + 12) != "WEBP") return MNN::CV::imread(file);
    const auto closeLibrary = [](void* handle) { dlclose(handle); };
    std::unique_ptr<void, decltype(closeLibrary)> library(dlopen("libwebp.so.7", RTLD_NOW | RTLD_LOCAL), closeLibrary);
    if (!library) throw std::runtime_error("WebP 解码库不可用，请安装 libwebp.so.7");
    using GetInfo = int (*)(const uint8_t*, size_t, int*, int*);
    using DecodeRgb = uint8_t* (*)(const uint8_t*, size_t, int*, int*);
    using Free = void (*)(void*);
    const auto info = reinterpret_cast<GetInfo>(dlsym(library.get(), "WebPGetInfo"));
    const auto decode = reinterpret_cast<DecodeRgb>(dlsym(library.get(), "WebPDecodeRGB"));
    const auto release = reinterpret_cast<Free>(dlsym(library.get(), "WebPFree"));
    if (!info || !decode || !release) throw std::runtime_error("WebP 解码库接口不可用");
    int width = 0, height = 0;
    if (!info(bytes.data(), bytes.size(), &width, &height) || width <= 0 || height <= 0
        || static_cast<int64_t>(width) * height > 32000000) throw std::runtime_error("WebP 图片数据或尺寸无效");
    std::unique_ptr<uint8_t, Free> rgb(decode(bytes.data(), bytes.size(), &width, &height), release);
    if (!rgb) throw std::runtime_error("WebP 图片解码失败");
    auto decoded = _Const(rgb.get(), {height, width, 3}, NHWC, halide_type_of<uint8_t>());
    return MNN::CV::cvtColor(decoded, MNN::CV::COLOR_RGB2BGR);
}
}
VisionEncoder::VisionEncoder() = default;
VisionEncoder::~VisionEncoder() = default;

void VisionEncoder::load(const std::string& directory, bool reference) {
    directory_ = directory;
    executor_ = Executor::newExecutor(MNN_FORWARD_CPU, BackendConfig{}, 2);
    ExecutorScope scope(executor_);
    ScheduleConfig cpu; cpu.type = MNN_FORWARD_CPU; cpu.numThread = 1;
    host_.reset(Executor::RuntimeManager::createRuntimeManager(cpu));
    Module::Config config; config.shapeMutable = true; config.rearrange = true;
    positions_.reset(Module::load({"position_ids"}, {"/rotary/Gather_output_0"}, (directory + "/llm.mnn").c_str(), host_, &config));
    if (!positions_) throw std::runtime_error("视觉位置子图加载失败");

#ifdef AASC_GPU_TEST_REFERENCE
    reference_ = reference;
    if (reference) {
        // 仅用于独立数值对照测试的 MNN CPU 参考路径
        ScheduleConfig refCfg; refCfg.type = MNN_FORWARD_CPU; refCfg.numThread = 2;
        BackendConfig precision; precision.precision = BackendConfig::Precision_High; refCfg.backendConfig = &precision;
        gpu_.reset(Executor::RuntimeManager::createRuntimeManager(refCfg));
        if (!gpu_) throw std::runtime_error("MNN CPU 视觉参考 runtime 不可用");
        vision_.reset(Module::load({}, {}, (directory + "/visual.mnn").c_str(), gpu_, &config));
        if (!vision_) throw std::runtime_error("视觉 CPU 参考模型加载失败");
        return;
    }
#else
    if (reference) throw std::runtime_error("正式视觉执行器不提供CPU模式");
#endif

    // 正式桌面 GPU 路径：使用自研 Vulkan Compute ViT（含 GPU 双线性缩放 + patchify，不依赖 MNN Vulkan）
    vitModel_ = std::make_unique<Qwen35VitModel>();
    if (!vitModel_->load(directory)) throw std::runtime_error("自研 Vulkan 视觉模型 visual.mnn 加载失败");
    vitVk_ = std::make_unique<Qwen35VitVkRuntime>();
    if (!vitVk_->init(*vitModel_, 1024, 2048 * 2048)) throw std::runtime_error("自研 Vulkan 视觉运行时初始化失败");
}
ImageFeatures VisionEncoder::encode(const std::string& file) {
    ExecutorScope scope(executor_);
    auto image = readImage(file);
    if (image == nullptr) throw std::runtime_error("图片解码失败");
    const auto imageInfo = image->getInfo();
    if (!imageInfo || imageInfo->dim.size() != 3) throw std::runtime_error("图片尺寸读取失败");
    const int srcH = imageInfo->dim[0], srcW = imageInfo->dim[1];
    const auto target = chooseVisionGrid(srcW, srcH);
    constexpr int patch = 16, merge = 2;
    const int gridH = target.height * merge, gridW = target.width * merge, count = gridH * gridW;

    if (!reference_) {
        if (!vitVk_) throw std::runtime_error("自研 Vulkan 视觉运行时未初始化");
        // 原图按 NHWC 读取 BGR 像素并打包为线性 RGBA8 送入 GPU，由 vit_resize_patchify.comp 完成 GPU 双线性缩放、归一化与 patch 重排
        auto bgrNhwc = _Convert(image, NHWC);
        const auto* bgrPtr = bgrNhwc->readMap<uint8_t>();
        if (!bgrPtr) throw std::runtime_error("图片像素读取失败");
        const size_t pixelCount = static_cast<size_t>(srcW) * static_cast<size_t>(srcH);
        std::vector<uint8_t> rgba(pixelCount * 4);
        for (size_t i = 0; i < pixelCount; ++i) {
            rgba[i * 4 + 0] = bgrPtr[i * 3 + 2]; // R
            rgba[i * 4 + 1] = bgrPtr[i * 3 + 1]; // G
            rgba[i * 4 + 2] = bgrPtr[i * 3 + 0]; // B
            rgba[i * 4 + 3] = 255;               // A
        }
        ImageFeatures result;
        result.height = target.height;
        result.width = target.width;
        if (!vitVk_->encode_rgba(rgba.data(), srcW, srcH, gridW, gridH, result.embedding)) {
            throw std::runtime_error("自研 Vulkan 视觉编码执行失败");
        }
        const size_t expected = static_cast<size_t>(target.height) * target.width * 1024;
        if (result.embedding.size() != expected) throw std::runtime_error("视觉特征维度不匹配");
        for (const auto value : result.embedding) if (!std::isfinite(value)) throw std::runtime_error("GPU视觉输出非有限数值");
        return result;
    }

    const auto info = vision_->getInfo();
    if (info->inputNames.size() != 5 || info->inputNames[3] != "idx_tensor")
        throw std::runtime_error("当前GPU图像入口要求固定Qwen3.5视觉模型");
    image = MNN::CV::resize(image, {gridW * patch, gridH * patch}, 0, 0, MNN::CV::INTER_LINEAR, MNN::CV::COLOR_BGR2RGB,
        {127.5f, 127.5f, 127.5f}, {1.f / 127.5f, 1.f / 127.5f, 1.f / 127.5f});
    image = _Convert(_Unsqueeze(image, {0}), NCHW);
    auto patches = _Concat({image, image}, 0);
    patches = _Reshape(patches, {1, 2, 3, gridH / merge, merge, patch, gridW / merge, merge, patch});
    patches = _Permute(patches, {0, 3, 6, 4, 7, 2, 1, 5, 8});
    patches = _Reshape(patches, {count, 3 * 2 * patch * patch});
    auto positions = _Input({2, count}, NCHW, halide_type_of<int>());
    auto indices = _Input({4, count}, NCHW, halide_type_of<int>());
    auto weights = _Input({4, count}, NCHW);
    auto mask = _Input({1, count, count}, NCHW);
    std::fill(mask->writeMap<float>(), mask->writeMap<float>() + count * count, 0);
    auto pos = positions->writeMap<int>(); auto ids = indices->writeMap<int>(); auto scale = weights->writeMap<float>();
    for (int h = 0; h < gridH; ++h) for (int w = 0; w < gridW; ++w) {
        const int index = ((h / 2) * (gridW / 2) + w / 2) * 4 + (h % 2) * 2 + w % 2;
        pos[index] = h; pos[count + index] = w;
        const float fh = float(h) * 47 / (gridH - 1), fw = float(w) * 47 / (gridW - 1);
        const int h0 = int(fh), h1 = std::min(47, h0 + 1), w0 = int(fw), w1 = std::min(47, w0 + 1);
        const float dh = fh - h0, dw = fw - w0;
        const int neighbors[] = {h0 * 48 + w0, h0 * 48 + w1, h1 * 48 + w0, h1 * 48 + w1};
        const float factors[] = {(1-dh)*(1-dw), (1-dh)*dw, dh*(1-dw), dh*dw};
        for (int n = 0; n < 4; ++n) { ids[n * count + index] = neighbors[n]; scale[n * count + index] = factors[n]; }
    }
    gpuHeavy_ = cpuHeavy_ = 0;
    const auto output = vision_->onForward({patches, positions, mask, indices, weights});
    if (output.empty() || output.size() > 2) {
        std::string names;
        for (const auto& name : info->outputNames) names += name + ",";
        throw std::runtime_error("视觉模型输出数量=" + std::to_string(output.size()) + "，名称=" + names);
    }
    const auto embedding = output[0]->getInfo();
    const auto deepstack = output.size() == 2 ? output[1]->getInfo() : nullptr;
    const int tokens = target.height * target.width;
    if (!embedding || embedding->size != tokens * 1024 || (deepstack && deepstack->size != 3 * tokens * 1024))
        throw std::runtime_error("视觉特征维度不匹配");
    const auto first = output[0]->readMap<float>();
    const auto second = deepstack ? output[1]->readMap<float>() : nullptr;
    if (!first || (deepstack && !second)) throw std::runtime_error("视觉GPU结果读回失败");
    ImageFeatures result; result.height = target.height; result.width = target.width;
    result.embedding.assign(first, first + embedding->size);
    if (deepstack) result.deepstack.assign(second, second + deepstack->size);
    if (!reference_ && (cpuHeavy_ > 0 || gpuHeavy_ == 0)) throw std::runtime_error("视觉重型算子没有完整在GPU执行");
    for (const auto value : result.embedding) if (!std::isfinite(value)) throw std::runtime_error("GPU视觉输出非有限数值");
    for (const auto value : result.deepstack) if (!std::isfinite(value)) throw std::runtime_error("GPU视觉中间特征非有限数值");
    return result;
}
std::vector<float> VisionEncoder::angles(const std::vector<int>& positions, int count) {
    ExecutorScope scope(executor_);
    auto input = _Input({3, count}, NCHW, halide_type_of<int>());
    std::copy(positions.begin(), positions.end(), input->writeMap<int>());
    const auto output = positions_->onForward({input})[0];
    const auto info = output->getInfo();
    if (!info || info->size != count * 32) throw std::runtime_error("位置角度维度不匹配");
    const float* data = output->readMap<float>();
    return std::vector<float>(data, data + info->size);
}
}
