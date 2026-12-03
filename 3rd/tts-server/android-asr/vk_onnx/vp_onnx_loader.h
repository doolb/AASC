#pragma once
#include <cstdint>
#include <string>
#include <vector>

struct VpConvLayer {
    int C_out = 0;
    int C_in = 0;
    int kH = 1;
    int kW = 1;
    int stride = 1;
    int pad = 0;
    std::vector<float> w; // [C_out, C_in, kH, kW]
    std::vector<float> b; // [C_out] (zero-filled if no bias in ONNX)
};

struct VpAffBlock {
    VpConvLayer att0; // 1x1, 2C -> C/4 + SiLU
    VpConvLayer att3; // 1x1, C/4 -> C + (1 + tanh) blend
};

struct VpRes2Block {
    VpConvLayer conv1; // 1x1, stride=1 or 2, + Clip(0,20)
    VpConvLayer convs0; // 3x3, s=1, p=1, + Clip(0,20)
    bool has_aff = false;
    VpAffBlock aff; // replaces (y0 + s1) in layer3 & layer4
    VpConvLayer convs1; // 3x3, s=1, p=1, + Clip(0,20)
    VpConvLayer conv3; // 1x1, s=1, + residual + Clip(0,20)
    bool has_shortcut = false;
    VpConvLayer shortcut; // 1x1, stride=1 or 2
};

struct Eres2NetModel {
    VpConvLayer stem; // /conv1/Conv (32, 1, 3, 3, s=1, p=1) + ReLU
    std::vector<VpRes2Block> layer1; // 3 blocks, C=64
    std::vector<VpRes2Block> layer2; // 4 blocks, C=128
    VpConvLayer ds1; // /layer1_downsample/Conv (128, 64, 3, 3, s=2, p=1)
    VpAffBlock fuse12;
    std::vector<VpRes2Block> layer3; // 6 blocks, C=256
    VpConvLayer ds2; // /layer2_downsample/Conv (256, 128, 3, 3, s=2, p=1)
    VpAffBlock fuse123;
    std::vector<VpRes2Block> layer4; // 3 blocks, C=512
    VpConvLayer ds3; // /layer3_downsample/Conv (512, 256, 3, 3, s=2, p=1)
    VpAffBlock fuse1234;

    int emb_dim = 512;
    int pool_dim = 10240;
    std::vector<float> seg1_w; // [512, 10240]
    std::vector<float> seg1_b; // [512]
};

bool load_eres2net_onnx(const std::string& path, Eres2NetModel& out);

// Fast IEEE-754 float32 -> float16 conversion
uint16_t vp_float_to_half(float f);

// Final seg_1 linear projection: [10240] -> [512] (~1.2ms on ARM64 NEON, saves 20MB GPU VRAM)
void vp_run_seg1_gemm(const Eres2NetModel& model, const float* pooled_10240, std::vector<float>& emb_out);
