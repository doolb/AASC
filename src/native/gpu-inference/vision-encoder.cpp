#include "vision-encoder.h"
#include "vision-attention.h"
#include <MNN/expr/ExprCreator.hpp>
#include <core/TensorUtils.hpp>
#include <core/Backend.hpp>
#include <cv/cv.hpp>
#include <nlohmann/json.hpp>
#include <fstream>
#include <cmath>
#include <set>
#include <stdexcept>

using namespace MNN;
using namespace MNN::Express;
namespace aasc_gpu {
void VisionEncoder::load(const std::string& directory, bool reference) {
    directory_ = directory;
    executor_ = Executor::newExecutor(MNN_FORWARD_CPU, BackendConfig{}, 2);
    ExecutorScope scope(executor_);
    ScheduleConfig gpu; gpu.type = MNN_FORWARD_VULKAN; gpu.numThread = 2;
#ifdef AASC_GPU_TEST_REFERENCE
    reference_ = reference;
    if (reference) gpu.type = MNN_FORWARD_CPU;
#else
    if (reference) throw std::runtime_error("正式视觉执行器不提供CPU模式");
#endif
    BackendConfig precision; precision.precision = BackendConfig::Precision_High; gpu.backendConfig = &precision;
    gpu_.reset(Executor::RuntimeManager::createRuntimeManager(gpu));
    if (!gpu_) throw std::runtime_error("MNN Vulkan视觉runtime不可用");
    gpu_->setMode(Interpreter::Session_Debug);
    ScheduleConfig cpu; cpu.type = MNN_FORWARD_CPU; cpu.numThread = 1;
    host_.reset(Executor::RuntimeManager::createRuntimeManager(cpu));
    Module::Config config; config.shapeMutable = true; config.rearrange = true;
    vision_.reset(reference ? Module::load({}, {}, (directory + "/visual.mnn").c_str(), gpu_, &config)
        : loadVisionWithExplicitAttention(directory + "/visual.mnn", gpu_, config));
    positions_.reset(Module::load({"position_ids"}, {"/rotary/Gather_output_0"}, (directory + "/llm.mnn").c_str(), host_, &config));
    if (!vision_ || !positions_) throw std::runtime_error("视觉GPU或位置子图加载失败");
    executor_->setCallBack([](const std::vector<Tensor*>&, const OperatorInfo*) { return true; },
        [this](const std::vector<Tensor*>& output, const OperatorInfo* info) {
            const std::set<std::string> heavy{"Convolution", "ConvolutionDepthwise", "MatMul", "Attention", "Softmax", "LayerNorm", "While"};
            if (!heavy.count(info->type())) return true;
            for (auto tensor : output) {
                auto backend = TensorUtils::getDescribeOrigin(tensor)->getBackend();
                if (!backend) continue;
                if (backend->type() == MNN_FORWARD_VULKAN) ++gpuHeavy_; else ++cpuHeavy_;
#ifdef AASC_GPU_TEST_REFERENCE
                if (diagnostic && tensor->getType().code == halide_type_float) {
                    Tensor host(tensor, Tensor::CAFFE);
                    if (tensor->copyToHostTensor(&host)) diagnostic(info->name(), std::vector<float>(host.host<float>(), host.host<float>() + host.elementSize()));
                }
#endif
            }
            return true;
        });
}
ImageFeatures VisionEncoder::encode(const std::string& file) {
    ExecutorScope scope(executor_);
    auto image = MNN::CV::imread(file);
    if (image == nullptr) throw std::runtime_error("图片解码失败");
    const auto info = vision_->getInfo();
    if (info->inputNames.size() != 5 || info->inputNames[3] != "idx_tensor")
        throw std::runtime_error("当前GPU图像入口要求固定Qwen3.5视觉模型");
    constexpr int patch = 16, merge = 2, size = 416, grid = size / patch, count = grid * grid;
    image = MNN::CV::resize(image, {size, size}, 0, 0, MNN::CV::INTER_LINEAR, MNN::CV::COLOR_BGR2RGB,
        {127.5f, 127.5f, 127.5f}, {1.f / 127.5f, 1.f / 127.5f, 1.f / 127.5f});
    image = _Convert(_Unsqueeze(image, {0}), NCHW);
    auto patches = _Concat({image, image}, 0);
    patches = _Reshape(patches, {1, 2, 3, grid / merge, merge, patch, grid / merge, merge, patch});
    patches = _Permute(patches, {0, 3, 6, 4, 7, 2, 1, 5, 8});
    patches = _Reshape(patches, {count, 3 * 2 * patch * patch});
    auto positions = _Input({2, count}, NCHW, halide_type_of<int>());
    auto indices = _Input({4, count}, NCHW, halide_type_of<int>());
    auto weights = _Input({4, count}, NCHW);
    auto mask = _Input({1, count, count}, NCHW);
    std::fill(mask->writeMap<float>(), mask->writeMap<float>() + count * count, 0);
    auto pos = positions->writeMap<int>(); auto ids = indices->writeMap<int>(); auto scale = weights->writeMap<float>();
    for (int h = 0; h < grid; ++h) for (int w = 0; w < grid; ++w) {
        const int index = ((h / 2) * (grid / 2) + w / 2) * 4 + (h % 2) * 2 + w % 2;
        pos[index] = h; pos[count + index] = w;
        const float fh = float(h) * 47 / (grid - 1), fw = float(w) * 47 / (grid - 1);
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
    const int tokens = (grid / 2) * (grid / 2);
    if (!embedding || embedding->size != tokens * 1024 || (deepstack && deepstack->size != 3 * tokens * 1024))
        throw std::runtime_error("视觉特征维度不匹配");
    const auto first = output[0]->readMap<float>();
    const auto second = deepstack ? output[1]->readMap<float>() : nullptr;
    if (!first || (deepstack && !second)) throw std::runtime_error("视觉GPU结果读回失败");
    ImageFeatures result; result.height = result.width = grid / 2;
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
