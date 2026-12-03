#include "vision-attention.h"
#include <MNN/expr/ExprCreator.hpp>
#include <MNN_generated.h>
#include <fstream>
#include <map>
#include <stdexcept>

using namespace MNN;
using namespace MNN::Express;
namespace aasc_gpu {
// 固定版本融合Attention在本机Vulkan结果异常；展开等价图，由同一GPU后端执行矩阵运算。
// 模型权重及输入输出保持原样，形状和缩放从Q动态计算，避免硬编码注意力头数。
Module* loadVisionWithExplicitAttention(const std::string& file,
    std::shared_ptr<Executor::RuntimeManager> runtime, const Module::Config& config) {
    std::ifstream stream(file, std::ios::binary);
    std::vector<uint8_t> bytes((std::istreambuf_iterator<char>(stream)), {});
    if (bytes.empty()) throw std::runtime_error("视觉模型文件为空");
    flatbuffers::Verifier verifier(bytes.data(), bytes.size());
    if (!VerifyNetBuffer(verifier)) throw std::runtime_error("视觉模型结构无效");
    std::unique_ptr<NetT> net(GetNet(bytes.data())->UnPack());
    std::vector<std::unique_ptr<OpT>> operators;
    int expanded = 0;
    for (auto& operation : net->oplists) {
        if (operation->type != OpType_Attention) { operators.push_back(std::move(operation)); continue; }
        const auto parameter = operation->main.AsAttentionParam();
        if (!parameter || parameter->kv_cache || operation->inputIndexes.size() != 4 || operation->outputIndexes.size() != 1)
            throw std::runtime_error("视觉Attention契约不受支持");
        auto query = _Input({1, -1, 1, 4}, NCHW); query->setName("query");
        auto key = _Input({1, -1, 1, 4}, NCHW); key->setName("key");
        auto value = _Input({1, -1, 1, 4}, NCHW); value->setName("value");
        auto mask = _Input({1, -1, -1}, NCHW); mask->setName("mask");
        auto shape = _Shape(query);
        auto dim = _Gather(shape, _Scalar<int>(3));
        auto scores = _MatMul(_Permute(query, {0, 2, 1, 3}), _Permute(key, {0, 2, 1, 3}), false, true);
        scores = scores * _Rsqrt(_Cast<float>(dim)) + mask;
        auto output = _Permute(_MatMul(_Softmax(scores, -1), _Permute(value, {0, 2, 1, 3})), {0, 2, 1, 3});
        const int leading[] = {0, 1}, trailing[] = {2, 3};
        auto finalShape = _Concat({_Gather(shape, _Const(leading, {2}, NCHW, halide_type_of<int>())),
            _ReduceProd(_Gather(shape, _Const(trailing, {2}, NCHW, halide_type_of<int>())), {0}, true)}, 0);
        output = _Reshape(output, finalShape); output->setName("result");
        NetT fragment; Variable::save({output}, &fragment);
        std::map<int, int> indices;
        const std::map<std::string, int> inputs{{"query", 0}, {"key", 1}, {"value", 2}, {"mask", 3}};
        for (const auto& node : fragment.oplists) if (node->type == OpType_Input) {
            indices[node->outputIndexes.at(0)] = operation->inputIndexes.at(inputs.at(node->name));
        }
        for (size_t i = 0; i < fragment.tensorName.size(); ++i) {
            if (indices.count(int(i))) continue;
            if (fragment.tensorName[i] == "result") { indices[int(i)] = operation->outputIndexes[0]; continue; }
            indices[int(i)] = net->tensorName.size();
            net->tensorName.push_back("aasc_attention_" + std::to_string(expanded) + "_" + std::to_string(i));
        }
        for (auto& node : fragment.oplists) {
            if (node->type == OpType_Input) continue;
            for (auto& index : node->inputIndexes) index = indices.at(index);
            for (auto& index : node->outputIndexes) index = indices.at(index);
            node->name = "aasc_attention_" + std::to_string(expanded) + "/" + node->name;
            operators.push_back(std::move(node));
        }
        ++expanded;
    }
    if (expanded == 0) throw std::runtime_error("固定视觉模型没有Attention节点");
    net->oplists = std::move(operators);
    net->tensorNumber = net->tensorName.size();
    flatbuffers::FlatBufferBuilder builder;
    builder.Finish(Net::Pack(builder, net.get()));
    runtime->setExternalFile(file + ".weight");
    return Module::load({}, {}, builder.GetBufferPointer(), builder.GetSize(), runtime, &config);
}
}
