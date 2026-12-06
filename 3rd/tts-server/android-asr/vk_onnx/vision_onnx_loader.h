#pragma once
#include <cstdint>
#include <string>
#include <unordered_map>
#include <vector>

// 通用视觉 ONNX 张量数据（支持 FP32 / INT64 / INT32，供 YOLO11 与 RapidOCR 复用）
struct VisionTensorData {
    std::string name;
    std::vector<int64_t> dims;
    int32_t data_type = 1; // 1=FLOAT, 6=INT32, 7=INT64, 10=FLOAT16
    std::vector<float> f32;
    std::vector<int64_t> i64;

    size_t numel() const {
        size_t n = 1;
        for (int64_t d : dims) n *= static_cast<size_t>(d > 0 ? d : 1);
        return dims.empty() ? (!f32.empty() ? f32.size() : i64.size()) : n;
    }
};

enum VisionActType : int {
    VISION_ACT_NONE = 0,
    VISION_ACT_RELU = 1,
    VISION_ACT_SILU = 2,
    VISION_ACT_SIGMOID = 3,
    VISION_ACT_HARDSIGMOID = 4,
};

struct VisionNode {
    std::string op_type;
    std::string name;
    std::vector<std::string> inputs;
    std::vector<std::string> outputs;

    // 常用算子属性（解析时展开，避免运行期查表）
    std::vector<int64_t> kernel_shape;
    std::vector<int64_t> strides;
    std::vector<int64_t> pads;
    std::vector<int64_t> dilations;
    std::vector<int64_t> perm;
    std::vector<int64_t> axes;
    int64_t group = 1;
    int64_t axis = 1;
    int64_t keepdims = 1;
    int64_t ceil_mode = 0;
    float alpha = 0.2f;   // HardSigmoid / LeakyRelu
    float beta = 0.5f;    // HardSigmoid
    float epsilon = 1e-5f;
    std::string mode;     // Resize mode: "nearest" / "linear"
    std::string coord_mode;
    std::string auto_pad; // "NOTSET" / "SAME_UPPER" / "SAME_LOWER" / "VALID"
    VisionActType fused_act = VISION_ACT_NONE;
};

struct VisionGraphIO {
    std::string name;
    std::vector<int64_t> dims; // <= 0 表示动态维度
};

// 零外部依赖通用 ONNX 模型（直接解析原始 .onnx 并执行 Conv+BN / Conv+Act 融合）
struct VisionOnnxModel {
    std::vector<VisionGraphIO> inputs;
    std::vector<VisionGraphIO> outputs;
    std::unordered_map<std::string, VisionTensorData> initializers;
    std::vector<VisionNode> nodes;

    bool load(const std::string& onnx_path);
};
