// SPDX-License-Identifier: MIT
// 阶段关系参考 lsfg-vk 1.0.0，Copyright (c) 2025 lsfg-vk，许可见 MIT-lsfg-vk.txt。
#include <windows.h>
#include <d3d11.h>
#include <wrl/client.h>
#include <algorithm>
#include <array>
#include <cstdint>
#include <cmath>
#include <cstring>
#include <fstream>
#include <iterator>
#include <map>
#include <memory>
#include <stdexcept>
#include <string>
#include <vector>

using Microsoft::WRL::ComPtr;

namespace {
void check(HRESULT result) {
    if (FAILED(result)) throw std::runtime_error("D3D11 call failed");
}

struct Image {
    ComPtr<ID3D11Texture2D> texture;
    ComPtr<ID3D11ShaderResourceView> input;
    ComPtr<ID3D11UnorderedAccessView> output;
    UINT width = 0;
    UINT height = 0;
};
using Images = std::vector<Image>;

struct AlphaLevel {
    Images halfA, halfB, quarter;
    std::array<Images, 3> history;
};
struct FlowLevel {
    Images first, second;
    Image primary, secondary;
};
struct Parameters {
    uint32_t offset[2]{};
    uint32_t first = 0, firstSecondary = 0, color = 0, hdr = 0;
    float scale = 1, timestamp = 0, threshold = 0.5f;
    uint32_t padding[3]{};
};
static_assert(sizeof(Parameters) == 48);

// 使用独立实例持有全部设备资源，播放线程负责调用和销毁。
class FrameGenerator {
    ComPtr<ID3D11Device> device;
    ComPtr<ID3D11DeviceContext> context;
    std::map<unsigned, ComPtr<ID3D11ComputeShader>> shaders;
    std::array<ComPtr<ID3D11SamplerState>, 3> samplers;
    std::array<ComPtr<ID3D11Buffer>, 5> constants;
    std::array<Image, 2> input;
    Image generated;
    std::array<Image, 7> pyramid;
    std::array<AlphaLevel, 7> alpha;
    Images betaA, betaB, betaOutput;
    std::array<FlowLevel, 7> gamma;
    std::array<FlowLevel, 3> delta;
    UINT width, height;
    DXGI_FORMAT format;
    bool performance;
    uint64_t frame = 0;
    unsigned history = 0;

    Image makeImage(UINT w, UINT h, DXGI_FORMAT imageFormat, bool writable = true) {
        Image image;
        image.width = std::max(1U, w); image.height = std::max(1U, h);
        D3D11_TEXTURE2D_DESC desc{};
        desc.Width = image.width; desc.Height = image.height;
        desc.MipLevels = 1; desc.ArraySize = 1; desc.Format = imageFormat;
        desc.SampleDesc.Count = 1; desc.Usage = D3D11_USAGE_DEFAULT;
        desc.BindFlags = D3D11_BIND_SHADER_RESOURCE | (writable ? D3D11_BIND_UNORDERED_ACCESS : 0);
        check(device->CreateTexture2D(&desc, nullptr, image.texture.GetAddressOf()));
        check(device->CreateShaderResourceView(image.texture.Get(), nullptr, image.input.GetAddressOf()));
        if (writable) check(device->CreateUnorderedAccessView(image.texture.Get(), nullptr, image.output.GetAddressOf()));
        return image;
    }
    Images makeImages(unsigned count, UINT w, UINT h, DXGI_FORMAT imageFormat = DXGI_FORMAT_R8G8B8A8_UNORM) {
        Images result;
        for (unsigned i = 0; i < count; ++i) result.push_back(makeImage(w, h, imageFormat));
        return result;
    }
    void loadShader(const wchar_t* directory, unsigned id) {
        const std::wstring filename = std::wstring(directory) + L"\\" + std::to_wstring(id) + L".dxbc";
        std::ifstream file(filename.c_str(), std::ios::binary);
        std::vector<char> bytes((std::istreambuf_iterator<char>(file)), std::istreambuf_iterator<char>());
        if (bytes.size() < 32 || bytes.size() > 16 * 1024 * 1024 || std::memcmp(bytes.data(), "DXBC", 4) != 0)
            throw std::runtime_error("invalid shader");
        ComPtr<ID3D11ComputeShader> shader;
        check(device->CreateComputeShader(bytes.data(), bytes.size(), nullptr, shader.GetAddressOf()));
        shaders.emplace(id, std::move(shader));
    }
    void makeSampler(unsigned index, D3D11_TEXTURE_ADDRESS_MODE address, float border) {
        D3D11_SAMPLER_DESC desc{};
        desc.Filter = D3D11_FILTER_MIN_MAG_MIP_LINEAR;
        desc.AddressU = desc.AddressV = desc.AddressW = address;
        desc.MaxAnisotropy = 1; desc.ComparisonFunc = D3D11_COMPARISON_NEVER;
        desc.MaxLOD = D3D11_FLOAT32_MAX;
        std::fill(std::begin(desc.BorderColor), std::end(desc.BorderColor), border);
        check(device->CreateSamplerState(&desc, samplers[index].GetAddressOf()));
    }
    void makeConstant(unsigned index, float timestamp, bool first, bool firstSecondary) {
        Parameters data{}; data.timestamp = timestamp; data.first = first; data.firstSecondary = firstSecondary;
        D3D11_BUFFER_DESC desc{};
        desc.ByteWidth = sizeof(data); desc.Usage = D3D11_USAGE_DEFAULT; desc.BindFlags = D3D11_BIND_CONSTANT_BUFFER;
        D3D11_SUBRESOURCE_DATA initial{}; initial.pSysMem = &data;
        check(device->CreateBuffer(&desc, &initial, constants[index].GetAddressOf()));
    }
    void setInterpolation(float timestamp) {
        // gamma/delta/重建各自使用同一时间位置；beta 的 0.5 常量单独保留。
        for (unsigned index = 1; index <= 3; ++index) {
            Parameters data{}; data.timestamp = timestamp;
            data.first = index == 2; data.firstSecondary = index == 3;
            context->UpdateSubresource(constants[index].Get(), 0, nullptr, &data, 0, 0);
        }
    }
    using Inputs = std::vector<ID3D11ShaderResourceView*>;
    using Outputs = std::vector<ID3D11UnorderedAccessView*>;
    static void append(Inputs& list, const Image& image) { list.push_back(image.input.Get()); }
    static void append(Inputs& list, const Images& images) { for (const auto& image : images) append(list, image); }
    static void append(Outputs& list, const Image& image) { list.push_back(image.output.Get()); }
    static void append(Outputs& list, const Images& images) { for (const auto& image : images) append(list, image); }
    static UINT groups(UINT value, UINT unit) { return (value + unit - 1) / unit; }

    void dispatch(unsigned shaderId, int constant, std::initializer_list<unsigned> samplerIds,
                  const Inputs& inputs, const Outputs& outputs, UINT x, UINT y) {
        if (inputs.size() > 16 || outputs.size() > 8 || samplerIds.size() > 2) throw std::runtime_error("binding count");
        ID3D11ShaderResourceView* emptyInputs[16]{};
        ID3D11UnorderedAccessView* emptyOutputs[8]{};
        UINT initialCounts[8]; std::fill(std::begin(initialCounts), std::end(initialCounts), UINT(-1));
        // 先解除前一阶段的全部视图，避免读写同一纹理时被 D3D11 自动置空。
        context->CSSetShaderResources(0, 16, emptyInputs);
        context->CSSetUnorderedAccessViews(0, 8, emptyOutputs, initialCounts);
        context->CSSetShader(shaders.at(shaderId).Get(), nullptr, 0);
        ID3D11Buffer* buffer = constant < 0 ? nullptr : constants.at(static_cast<unsigned>(constant)).Get();
        context->CSSetConstantBuffers(0, 1, &buffer);
        ID3D11SamplerState* selected[2]{};
        unsigned samplerCount = 0;
        for (unsigned id : samplerIds) selected[samplerCount++] = samplers.at(id).Get();
        context->CSSetSamplers(0, 2, selected);
        if (!inputs.empty()) context->CSSetShaderResources(0, static_cast<UINT>(inputs.size()), inputs.data());
        if (!outputs.empty()) context->CSSetUnorderedAccessViews(0, static_cast<UINT>(outputs.size()), outputs.data(), initialCounts);
        context->Dispatch(x, y, 1);
    }

    void runAlpha(unsigned level, unsigned slot) {
        auto& a = alpha[level];
        const UINT hx = groups(a.halfA[0].width, 8), hy = groups(a.halfA[0].height, 8);
        const UINT qx = groups(a.quarter[0].width, 8), qy = groups(a.quarter[0].height, 8);
        const unsigned id = performance ? 290 : 267;
        Inputs in; Outputs out;
        append(in, pyramid[level]); append(out, a.halfA); dispatch(id, -1, {0}, in, out, hx, hy);
        in.clear(); out.clear(); append(in, a.halfA); append(out, a.halfB); dispatch(id + 1, -1, {0}, in, out, hx, hy);
        in.clear(); out.clear(); append(in, a.halfB); append(out, a.quarter); dispatch(id + 2, -1, {0}, in, out, qx, qy);
        in.clear(); out.clear(); append(in, a.quarter); append(out, a.history[slot]); dispatch(id + 3, -1, {0}, in, out, qx, qy);
    }

    void runBeta(unsigned slot) {
        const unsigned id = performance ? 298 : 275;
        const UINT x = groups(betaA[0].width, 8), y = groups(betaA[0].height, 8);
        Inputs in; Outputs out;
        append(in, alpha[0].history[(slot + 1) % 3]); append(in, alpha[0].history[(slot + 2) % 3]);
        append(in, alpha[0].history[slot]); append(out, betaA); dispatch(id, -1, {1}, in, out, x, y);
        in.clear(); out.clear(); append(in, betaA); append(out, betaB); dispatch(id + 1, -1, {0}, in, out, x, y);
        in.clear(); out.clear(); append(in, betaB); append(out, betaA); dispatch(id + 2, -1, {0}, in, out, x, y);
        in.clear(); out.clear(); append(in, betaA); append(out, betaB); dispatch(id + 3, -1, {0}, in, out, x, y);
        in.clear(); out.clear(); append(in, betaB); append(out, betaOutput);
        dispatch(id + 4, 4, {0}, in, out, groups(betaA[0].width, 32), groups(betaA[0].height, 32));
    }

    void runGamma(unsigned level, unsigned slot) {
        auto& g = gamma[level];
        const unsigned ids[] = {performance ? 280U : 257U, performance ? 282U : 259U,
                                performance ? 283U : 260U, performance ? 284U : 261U,
                                performance ? 285U : 262U};
        const UINT x = groups(g.first[0].width, 8), y = groups(g.first[0].height, 8);
        const Image* prior = level ? &gamma[level - 1].primary : nullptr;
        const int constant = level ? 1 : 2;
        Inputs in; Outputs out;
        append(in, alpha[6 - level].history[(slot + 2) % 3]); append(in, alpha[6 - level].history[slot]);
        in.push_back(prior ? prior->input.Get() : nullptr);
        for (unsigned i = 0; i < 3; ++i) append(out, g.first[i]);
        dispatch(ids[0], constant, {1, 2}, in, out, x, y);
        in.clear(); out.clear(); for (unsigned i = 0; i < 3; ++i) append(in, g.first[i]); append(out, g.second);
        dispatch(ids[1], -1, {0}, in, out, x, y);
        in.clear(); out.clear(); append(in, g.second); for (unsigned i = 0; i < g.second.size(); ++i) append(out, g.first[i]);
        dispatch(ids[2], -1, {0}, in, out, x, y);
        in.clear(); out.clear(); for (unsigned i = 0; i < g.second.size(); ++i) append(in, g.first[i]); append(out, g.second);
        dispatch(ids[3], -1, {0}, in, out, x, y);
        in.clear(); out.clear(); append(in, g.second); in.push_back(prior ? prior->input.Get() : nullptr);
        append(in, betaOutput[std::min(6U - level, 5U)]); append(out, g.primary);
        dispatch(ids[4], constant, {0, 2}, in, out, x, y);
    }

    void runDelta(unsigned index, unsigned slot) {
        auto& d = delta[index];
        const unsigned level = index + 4;
        const unsigned normal[] = {257, 263, 264, 265, 266, 258, 271, 272, 273, 274};
        const unsigned fast[] = {280, 286, 287, 288, 289, 281, 294, 295, 296, 297};
        const unsigned* ids = performance ? fast : normal;
        const UINT x = groups(d.first[0].width, 8), y = groups(d.first[0].height, 8);
        const Image* previousGamma = index ? &gamma[level - 1].primary : nullptr;
        const Image* previousFirst = index ? &delta[index - 1].primary : nullptr;
        const Image* previousSecond = index ? &delta[index - 1].secondary : nullptr;
        const int constant = index ? 1 : 3;
        Inputs in; Outputs out;
        auto histories = [&] { append(in, alpha[6 - level].history[(slot + 2) % 3]); append(in, alpha[6 - level].history[slot]); };
        auto optional = [&](const Image* value) { in.push_back(value ? value->input.Get() : nullptr); };
        histories(); optional(previousGamma); for (unsigned i = 0; i < 3; ++i) append(out, d.first[i]);
        dispatch(ids[0], constant, {1, 2}, in, out, x, y);
        in.clear(); out.clear(); for (unsigned i = 0; i < 3; ++i) append(in, d.first[i]); append(out, d.second);
        dispatch(ids[1], -1, {0}, in, out, x, y);
        in.clear(); out.clear(); append(in, d.second); for (unsigned i = 0; i < d.second.size(); ++i) append(out, d.first[i]);
        dispatch(ids[2], -1, {0}, in, out, x, y);
        in.clear(); out.clear(); for (unsigned i = 0; i < d.second.size(); ++i) append(in, d.first[i]); append(out, d.second);
        dispatch(ids[3], -1, {0}, in, out, x, y);
        in.clear(); out.clear(); append(in, d.second); optional(previousGamma); append(in, betaOutput[6 - level]); append(out, d.primary);
        dispatch(ids[4], constant, {0, 2}, in, out, x, y);
        in.clear(); out.clear(); histories(); optional(previousGamma); optional(previousFirst);
        const unsigned smallCount = performance ? 1 : 2;
        for (unsigned i = 0; i < smallCount; ++i) append(out, d.second[i]);
        dispatch(ids[5], constant, {1, 2}, in, out, x, y);
        for (unsigned pass = 6; pass <= 8; ++pass) {
            in.clear(); out.clear();
            const Images& source = pass % 2 == 0 ? d.second : d.first;
            const Images& target = pass % 2 == 0 ? d.first : d.second;
            for (unsigned i = 0; i < smallCount; ++i) { append(in, source[i]); append(out, target[i]); }
            dispatch(ids[pass], -1, {0}, in, out, x, y);
        }
        in.clear(); out.clear(); for (unsigned i = 0; i < smallCount; ++i) append(in, d.first[i]);
        optional(previousSecond); append(out, d.secondary); dispatch(ids[9], constant, {0, 2}, in, out, x, y);
    }

public:
    FrameGenerator(ID3D11Device* dev, ID3D11DeviceContext* ctx, const wchar_t* directory,
                   UINT w, UINT h, DXGI_FORMAT imageFormat, bool fast)
        : device(dev), context(ctx), width(w), height(h), format(imageFormat), performance(fast) {
        for (unsigned id = 255; id <= 302; ++id) loadShader(directory, id);
        makeSampler(0, D3D11_TEXTURE_ADDRESS_BORDER, 0);
        makeSampler(1, D3D11_TEXTURE_ADDRESS_BORDER, 1);
        makeSampler(2, D3D11_TEXTURE_ADDRESS_CLAMP, 0);
        makeConstant(0, 0, false, false); makeConstant(1, 0.5f, false, false);
        makeConstant(2, 0.5f, true, false); makeConstant(3, 0.5f, false, true);
        makeConstant(4, 0.5f, false, false);
        for (auto& image : input) image = makeImage(w, h, imageFormat, false);
        generated = makeImage(w, h, imageFormat);
        const unsigned alphaHalf = fast ? 1 : 2, alphaQuarter = fast ? 2 : 4;
        const unsigned flowFirst = fast ? 3 : 4, flowSecond = fast ? 2 : 4;
        for (unsigned i = 0; i < 7; ++i) {
            const UINT pw = std::max(1U, w >> i), ph = std::max(1U, h >> i);
            pyramid[i] = makeImage(pw, ph, DXGI_FORMAT_R8_UNORM);
            const UINT hw = (pw + 1) / 2, hh = (ph + 1) / 2;
            const UINT qw = (hw + 1) / 2, qh = (hh + 1) / 2;
            alpha[i].halfA = makeImages(alphaHalf, hw, hh); alpha[i].halfB = makeImages(alphaHalf, hw, hh);
            alpha[i].quarter = makeImages(alphaQuarter, qw, qh);
            for (auto& slot : alpha[i].history) slot = makeImages(alphaQuarter, qw, qh);
        }
        const UINT bw = alpha[0].quarter[0].width, bh = alpha[0].quarter[0].height;
        betaA = makeImages(2, bw, bh); betaB = makeImages(2, bw, bh);
        for (unsigned i = 0; i < 6; ++i) betaOutput.push_back(makeImage(bw >> i, bh >> i, DXGI_FORMAT_R8_UNORM));
        for (unsigned i = 0; i < 7; ++i) {
            const UINT fw = alpha[6 - i].quarter[0].width, fh = alpha[6 - i].quarter[0].height;
            gamma[i].first = makeImages(flowFirst, fw, fh); gamma[i].second = makeImages(flowSecond, fw, fh);
            gamma[i].primary = makeImage(fw, fh, DXGI_FORMAT_R16G16B16A16_FLOAT);
            if (i >= 4) {
                auto& d = delta[i - 4];
                d.first = makeImages(flowFirst, fw, fh); d.second = makeImages(flowSecond, fw, fh);
                d.primary = makeImage(fw, fh, DXGI_FORMAT_R16G16B16A16_FLOAT);
                d.secondary = makeImage(fw, fh, DXGI_FORMAT_R16G16B16A16_FLOAT);
            }
        }
    }
    void reset() { history = 0; }
    ID3D11Texture2D* current() const { return frame ? input[(frame - 1) % 2].texture.Get() : nullptr; }
    bool advance(ID3D11Texture2D* source) {
        const unsigned inputSlot = static_cast<unsigned>(frame % 2), historySlot = static_cast<unsigned>(frame % 3);
        context->CopyResource(input[inputSlot].texture.Get(), source);
        Inputs in; Outputs out;
        append(in, input[inputSlot]); for (const auto& image : pyramid) append(out, image);
        dispatch(255, 0, {0}, in, out, groups(width, 64), groups(height, 64));
        for (int i = 6; i >= 0; --i) runAlpha(static_cast<unsigned>(i), historySlot);
        runBeta(historySlot);
        clearBindings();
        ++frame; history = std::min(3U, history + 1);
        return history >= 3;
    }
    ID3D11Texture2D* interpolate(float timestamp) {
        if (history < 3 || !std::isfinite(timestamp) || timestamp <= 0 || timestamp >= 1) return nullptr;
        const unsigned inputSlot = static_cast<unsigned>((frame - 1) % 2), historySlot = static_cast<unsigned>((frame - 1) % 3);
        setInterpolation(timestamp);
        for (unsigned i = 0; i < 7; ++i) { runGamma(i, historySlot); if (i >= 4) runDelta(i - 4, historySlot); }
        Inputs in; Outputs out; append(in, input[1 - inputSlot]); append(in, input[inputSlot]);
        append(in, gamma[6].primary); append(in, delta[2].primary); append(in, delta[2].secondary); append(out, generated);
        dispatch(256, 1, {0, 2}, in, out, groups(width, 16), groups(height, 16));
        clearBindings();
        return generated.texture.Get();
    }
    ID3D11Texture2D* process(ID3D11Texture2D* source) {
        return advance(source) ? interpolate(0.5f) : nullptr;
    }
private:
    void clearBindings() {
        ID3D11ShaderResourceView* clearInputs[16]{};
        ID3D11UnorderedAccessView* clearOutputs[8]{};
        UINT counts[8]; std::fill(std::begin(counts), std::end(counts), UINT(-1));
        context->CSSetShaderResources(0, 16, clearInputs);
        context->CSSetUnorderedAccessViews(0, 8, clearOutputs, counts);
        context->CSSetShader(nullptr, nullptr, 0);
    }
};

struct Instance {
    ComPtr<ID3D11Device> device;
    ComPtr<ID3D11DeviceContext> context;
    std::unique_ptr<FrameGenerator> generator;
    UINT width, height;
    DXGI_FORMAT format;
};
}

extern "C" __declspec(dllexport) int __cdecl aasc_fg_create(
    ID3D11Device* device, ID3D11DeviceContext* context, const wchar_t* directory,
    UINT width, UINT height, int format, int performance, Instance** result) noexcept {
    if (!result) return -1;
    *result = nullptr;
    if (!device || !context || !directory || !*directory || width < 64 || height < 64 || width > 7680 || height > 4320)
        return -1;
    try {
        ComPtr<ID3D11Device> owner; context->GetDevice(owner.GetAddressOf());
        if (owner.Get() != device) return -1;
        const auto pixelFormat = static_cast<DXGI_FORMAT>(format);
        if (pixelFormat != DXGI_FORMAT_R8G8B8A8_UNORM && pixelFormat != DXGI_FORMAT_B8G8R8A8_UNORM) return -1;
        auto instance = std::make_unique<Instance>();
        instance->device = device; instance->context = context;
        instance->width = width; instance->height = height; instance->format = pixelFormat;
        instance->generator = std::make_unique<FrameGenerator>(device, context, directory, width, height, pixelFormat, performance != 0);
        *result = instance.release();
        return 0;
    } catch (...) { return -2; }
}

extern "C" __declspec(dllexport) int __cdecl aasc_fg_process(
    Instance* instance, ID3D11Texture2D* input, ID3D11Texture2D** output) noexcept {
    if (!instance || !input || !output) return -1;
    *output = nullptr;
    try {
        D3D11_TEXTURE2D_DESC desc{}; input->GetDesc(&desc);
        if (desc.Width != instance->width || desc.Height != instance->height || desc.Format != instance->format ||
            desc.MipLevels != 1 || desc.ArraySize != 1 || desc.SampleDesc.Count != 1) return -1;
        *output = instance->generator->process(input);
        return *output ? 1 : 0;
    } catch (...) { return -2; }
}
extern "C" __declspec(dllexport) int __cdecl aasc_fg_advance(
    Instance* instance, ID3D11Texture2D* input) noexcept {
    if (!instance || !input) return -1;
    try {
        D3D11_TEXTURE2D_DESC desc{}; input->GetDesc(&desc);
        if (desc.Width != instance->width || desc.Height != instance->height || desc.Format != instance->format ||
            desc.MipLevels != 1 || desc.ArraySize != 1 || desc.SampleDesc.Count != 1) return -1;
        return instance->generator->advance(input) ? 1 : 0;
    } catch (...) { return -2; }
}
extern "C" __declspec(dllexport) int __cdecl aasc_fg_interpolate(
    Instance* instance, float timestamp, ID3D11Texture2D** output) noexcept {
    if (!instance || !output || !std::isfinite(timestamp) || timestamp <= 0 || timestamp >= 1) return -1;
    *output = nullptr;
    try {
        *output = instance->generator->interpolate(timestamp);
        return *output ? 1 : 0;
    } catch (...) { return -2; }
}
extern "C" __declspec(dllexport) void __cdecl aasc_fg_reset(Instance* instance) noexcept {
    if (instance) instance->generator->reset();
}
extern "C" __declspec(dllexport) ID3D11Texture2D* __cdecl aasc_fg_current(Instance* instance) noexcept {
    return instance ? instance->generator->current() : nullptr;
}
extern "C" __declspec(dllexport) void __cdecl aasc_fg_destroy(Instance* instance) noexcept { delete instance; }

namespace {
struct ScalingParameters {
    uint32_t sourceWidth, sourceHeight, capturedWidth, capturedHeight;
    uint32_t sourceX, sourceY, gamma, reserved;
    uint32_t outputWidth, outputHeight, outputX, outputY;
};
static_assert(sizeof(ScalingParameters) == 48);

// LS1 按源纹理尺寸计算特征，再按目标视口尺寸重建，所有对象属于同一设备。
class Ls1Scaler {
    ComPtr<ID3D11Device> device;
    ComPtr<ID3D11DeviceContext> context;
    ComPtr<ID3D11Texture2D> source;
    ComPtr<ID3D11ShaderResourceView> sourceView;
    ComPtr<ID3D11SamplerState> sampler;
    ComPtr<ID3D11Buffer> constants;
    std::array<ComPtr<ID3D11ComputeShader>, 4> shaders;
    Image first, second, feature, output;
    UINT sourceWidth, sourceHeight, outputWidth, outputHeight;
    bool performance;

    Image image(UINT width, UINT height, DXGI_FORMAT format) {
        Image result;
        result.width = width; result.height = height;
        D3D11_TEXTURE2D_DESC desc{};
        desc.Width = width; desc.Height = height; desc.MipLevels = 1; desc.ArraySize = 1;
        desc.Format = format; desc.SampleDesc.Count = 1; desc.Usage = D3D11_USAGE_DEFAULT;
        desc.BindFlags = D3D11_BIND_SHADER_RESOURCE | D3D11_BIND_UNORDERED_ACCESS;
        check(device->CreateTexture2D(&desc, nullptr, result.texture.GetAddressOf()));
        check(device->CreateShaderResourceView(result.texture.Get(), nullptr, result.input.GetAddressOf()));
        check(device->CreateUnorderedAccessView(result.texture.Get(), nullptr, result.output.GetAddressOf()));
        return result;
    }
    void shader(unsigned index, const wchar_t* directory, unsigned id) {
        const std::wstring filename = std::wstring(directory) + L"\\" + std::to_wstring(id) + L".dxbc";
        std::ifstream file(filename.c_str(), std::ios::binary);
        std::vector<char> bytes((std::istreambuf_iterator<char>(file)), std::istreambuf_iterator<char>());
        if (bytes.size() < 32 || bytes.size() > 16 * 1024 * 1024 || std::memcmp(bytes.data(), "DXBC", 4) != 0)
            throw std::runtime_error("invalid LS1 shader");
        check(device->CreateComputeShader(bytes.data(), bytes.size(), nullptr, shaders[index].GetAddressOf()));
    }
    void dispatch(unsigned index, ID3D11ShaderResourceView* input0, ID3D11ShaderResourceView* input1,
                  ID3D11UnorderedAccessView* destination, UINT width, UINT height) {
        ID3D11ShaderResourceView* clearInputs[16]{};
        ID3D11UnorderedAccessView* clearOutputs[8]{};
        UINT counts[8]; std::fill(std::begin(counts), std::end(counts), UINT(-1));
        context->CSSetShaderResources(0, 16, clearInputs);
        context->CSSetUnorderedAccessViews(0, 8, clearOutputs, counts);
        ID3D11ShaderResourceView* inputs[] = {input0, input1};
        ID3D11SamplerState* samplerPointer = sampler.Get();
        ID3D11Buffer* constantPointer = constants.Get();
        context->CSSetShader(shaders[index].Get(), nullptr, 0);
        context->CSSetShaderResources(0, 2, inputs);
        context->CSSetUnorderedAccessViews(0, 1, &destination, counts);
        context->CSSetSamplers(0, 1, &samplerPointer);
        context->CSSetConstantBuffers(0, 1, &constantPointer);
        context->Dispatch((width + 15) / 16, (height + 15) / 16, 1);
    }
public:
    Ls1Scaler(ID3D11Device* dev, ID3D11DeviceContext* ctx, const wchar_t* directory,
              ID3D11Texture2D* input, UINT outWidth, UINT outHeight, unsigned variant, bool fast)
        : device(dev), context(ctx), source(input), outputWidth(outWidth), outputHeight(outHeight), performance(fast) {
        D3D11_TEXTURE2D_DESC desc{}; input->GetDesc(&desc);
        sourceWidth = desc.Width; sourceHeight = desc.Height;
        check(device->CreateShaderResourceView(input, nullptr, sourceView.GetAddressOf()));
        D3D11_SAMPLER_DESC samplerDesc{};
        samplerDesc.Filter = D3D11_FILTER_MIN_MAG_MIP_LINEAR;
        samplerDesc.AddressU = samplerDesc.AddressV = samplerDesc.AddressW = D3D11_TEXTURE_ADDRESS_CLAMP;
        samplerDesc.MaxAnisotropy = 1; samplerDesc.ComparisonFunc = D3D11_COMPARISON_NEVER; samplerDesc.MaxLOD = D3D11_FLOAT32_MAX;
        check(device->CreateSamplerState(&samplerDesc, sampler.GetAddressOf()));
        ScalingParameters params{sourceWidth, sourceHeight, sourceWidth, sourceHeight, 0, 0, 0, 0, outWidth, outHeight, 0, 0};
        D3D11_BUFFER_DESC bufferDesc{};
        bufferDesc.ByteWidth = sizeof(params); bufferDesc.Usage = D3D11_USAGE_IMMUTABLE; bufferDesc.BindFlags = D3D11_BIND_CONSTANT_BUFFER;
        D3D11_SUBRESOURCE_DATA data{}; data.pSysMem = &params;
        check(device->CreateBuffer(&bufferDesc, &data, constants.GetAddressOf()));
        if (fast) {
            shader(0, directory, 141 + variant);
        } else {
            for (unsigned i = 0; i < 3; ++i) shader(i, directory, 147 + variant * 3 + i);
            first = image(sourceWidth, sourceHeight, DXGI_FORMAT_R8G8B8A8_UNORM);
            second = image(sourceWidth, sourceHeight, DXGI_FORMAT_R8G8B8A8_UNORM);
        }
        shader(3, directory, 146);
        feature = image(sourceWidth * 2, sourceHeight * 2, DXGI_FORMAT_R8_SNORM);
        output = image(outWidth, outHeight, desc.Format);
    }
    ID3D11Texture2D* process() {
        if (performance) {
            dispatch(0, sourceView.Get(), nullptr, feature.output.Get(), sourceWidth, sourceHeight);
        } else {
            dispatch(0, sourceView.Get(), nullptr, first.output.Get(), sourceWidth, sourceHeight);
            dispatch(1, first.input.Get(), nullptr, second.output.Get(), sourceWidth, sourceHeight);
            dispatch(2, second.input.Get(), nullptr, feature.output.Get(), sourceWidth, sourceHeight);
        }
        dispatch(3, feature.input.Get(), sourceView.Get(), output.output.Get(), outputWidth, outputHeight);
        ID3D11ShaderResourceView* clearInputs[16]{};
        ID3D11UnorderedAccessView* clearOutputs[8]{};
        UINT counts[8]; std::fill(std::begin(counts), std::end(counts), UINT(-1));
        context->CSSetShaderResources(0, 16, clearInputs);
        context->CSSetUnorderedAccessViews(0, 8, clearOutputs, counts);
        context->CSSetShader(nullptr, nullptr, 0);
        return output.texture.Get();
    }
};
}

extern "C" __declspec(dllexport) int __cdecl aasc_ls1_create(
    ID3D11Device* device, ID3D11DeviceContext* context, const wchar_t* directory, ID3D11Texture2D* source,
    UINT width, UINT height, unsigned variant, int performance, Ls1Scaler** result) noexcept {
    if (!result) return -1;
    *result = nullptr;
    if (!device || !context || !directory || !*directory || !source || width == 0 || height == 0 ||
        width > 7680 || height > 4320 || variant >= 5) return -1;
    try {
        ComPtr<ID3D11Device> owner, sourceOwner;
        context->GetDevice(owner.GetAddressOf()); source->GetDevice(sourceOwner.GetAddressOf());
        if (owner.Get() != device || sourceOwner.Get() != device) return -1;
        D3D11_TEXTURE2D_DESC desc{}; source->GetDesc(&desc);
        if (!desc.Width || !desc.Height || desc.Width > 3840 || desc.Height > 2160 || desc.MipLevels != 1 ||
            desc.ArraySize != 1 || desc.SampleDesc.Count != 1 || !(desc.BindFlags & D3D11_BIND_SHADER_RESOURCE) ||
            (desc.Format != DXGI_FORMAT_R8G8B8A8_UNORM && desc.Format != DXGI_FORMAT_B8G8R8A8_UNORM)) return -1;
        auto scaler = std::make_unique<Ls1Scaler>(device, context, directory, source, width, height, variant, performance != 0);
        *result = scaler.release();
        return 0;
    } catch (...) { return -2; }
}
extern "C" __declspec(dllexport) int __cdecl aasc_ls1_process(Ls1Scaler* instance, ID3D11Texture2D** output) noexcept {
    if (!instance || !output) return -1;
    *output = nullptr;
    try { *output = instance->process(); return *output ? 0 : -2; }
    catch (...) { return -2; }
}
extern "C" __declspec(dllexport) void __cdecl aasc_ls1_destroy(Ls1Scaler* instance) noexcept { delete instance; }
