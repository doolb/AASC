#include "vision-encoder.h"
#include "vision-layout.h"
#include "qwen35_vit_loader.h"
#include "qwen35_vit_vk.h"
#include <MNN_generated.h>
#include <windows.h>
#include <wincodec.h>
#include <wrl/client.h>
#include <filesystem>
#include <fstream>
#include <iterator>

namespace aasc_gpu {
using Microsoft::WRL::ComPtr;
VisionEncoder::VisionEncoder() = default;
VisionEncoder::~VisionEncoder() = default;

void VisionEncoder::load(const std::string& directory, bool reference) {
    if (reference) throw std::runtime_error("Windows 不提供 CPU 参考模式");
    // 固定 Qwen3.5 模型的 mRoPE 子图仅涉及乘法、转置和索引。
    // 使用二进制模型中的完整精度常量，JSON 导出的低频项存在舍入损失。
    std::ifstream input(directory + "/llm.mnn", std::ios::binary);
    std::vector<uint8_t> bytes((std::istreambuf_iterator<char>(input)), {});
    flatbuffers::Verifier verifier(bytes.data(), bytes.size());
    if (bytes.empty() || !MNN::VerifyNetBuffer(verifier)) throw std::runtime_error("llm.mnn 无效");
    auto ops = MNN::GetNet(bytes.data())->oplists();
    bool foundFrequency = false, foundGather = false;
    if (ops) for (auto op : *ops) {
        auto blob = op->main_as_Blob();
        if (!blob || !op->name()) continue;
        if (op->name()->str() == "/rotary/Constant_1_output_0" && blob->float32s() && blob->float32s()->size() == 32) {
            std::copy_n(blob->float32s()->begin(), 32, frequency_);
            foundFrequency = true;
        }
        if (op->name()->str() == "onnx::Gather_413" && blob->int32s() && blob->int32s()->size() == 32) {
            std::copy_n(blob->int32s()->begin(), 32, gather_);
            foundGather = true;
        }
    }
    if (!foundFrequency || !foundGather) throw std::runtime_error("模型缺少 Qwen3.5 位置参数");
    for (int index : gather_) if (index < 0 || index >= 96) throw std::runtime_error("模型位置索引无效");
    vitModel_ = std::make_unique<Qwen35VitModel>();
    if (!vitModel_->load(directory)) throw std::runtime_error("视觉模型加载失败");
    vitVk_ = std::make_unique<Qwen35VitVkRuntime>();
    if (!vitVk_->init(*vitModel_, 1024, 2048 * 2048)) throw std::runtime_error("视觉 Vulkan 初始化失败");
}

std::vector<float> VisionEncoder::angles(const std::vector<int>& positions, int count) {
    if (count < 0 || positions.size() != size_t(count) * 3) throw std::runtime_error("位置维度无效");
    std::vector<float> result(size_t(count) * 32);
    for (int t = 0; t < count; ++t) for (int i = 0; i < 32; ++i) {
        const int index = gather_[i];
        result[t * 32 + i] = positions[(index / 32) * count + t] * frequency_[index % 32];
    }
    return result;
}

ImageFeatures VisionEncoder::encode(const std::string& file) {
    // 每个请求独立释放 WIC 对象和文件句柄，确保服务端能及时删除图片。
    if (FAILED(CoInitializeEx(nullptr, COINIT_MULTITHREADED))) throw std::runtime_error("COM 初始化失败");
    struct Apartment { ~Apartment() { CoUninitialize(); } } apartment;
    ComPtr<IWICImagingFactory> factory;
    ComPtr<IWICBitmapDecoder> decoder;
    ComPtr<IWICBitmapFrameDecode> frame;
    ComPtr<IWICFormatConverter> converter;
    UINT w = 0, h = 0;
    if (FAILED(CoCreateInstance(CLSID_WICImagingFactory, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&factory))) ||
        FAILED(factory->CreateDecoderFromFilename(std::filesystem::u8path(file).c_str(), nullptr, GENERIC_READ,
            WICDecodeMetadataCacheOnDemand, &decoder)) || FAILED(decoder->GetFrame(0, &frame)))
        throw std::runtime_error("Windows 图片解码失败，请检查图片或 WebP 扩展");
    if (FAILED(frame->GetSize(&w, &h)) || !w || !h || uint64_t(w) * h > 32000000)
        throw std::runtime_error("图片尺寸无效");
    std::vector<uint8_t> pixels(w * h * 4);
    if (FAILED(factory->CreateFormatConverter(&converter)) ||
        FAILED(converter->Initialize(frame.Get(), GUID_WICPixelFormat32bppRGBA, WICBitmapDitherTypeNone,
            nullptr, 0, WICBitmapPaletteTypeCustom)) ||
        FAILED(converter->CopyPixels(nullptr, 4 * w, pixels.size(), pixels.data())))
        throw std::runtime_error("Windows RGBA 转换失败");
    const auto grid = chooseVisionGrid(w, h);
    ImageFeatures result;
    result.width = grid.width;
    result.height = grid.height;
    if (!vitVk_->encode_rgba(pixels.data(), w, h, grid.width * 2, grid.height * 2, result.embedding)
        || result.embedding.size() != size_t(grid.width * grid.height) * 1024)
        throw std::runtime_error("Vulkan 视觉编码失败");
    for (float value : result.embedding) if (!std::isfinite(value)) throw std::runtime_error("视觉输出无效");
    return result;
}
}
