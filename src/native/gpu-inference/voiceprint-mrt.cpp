#include "voiceprint-mrt.h"
#include "mrt-device.h"
#include "vp_mrt_spv.h"
#include <algorithm>
#include <stdexcept>

namespace aasc_gpu {
struct VoiceprintMrt::Impl {
    struct Conv { int C_out, C_in, stride; unsigned w, b; };
    struct Aff { Conv att0, att3; };
    struct Block { Conv conv1, convs0, convs1, conv3, shortcut; bool has_aff, has_shortcut; Aff aff; };
    struct Target { unsigned tex; };
    struct Stage { Target a, b, t, y0, y1, sc, fuse, aff; };
    MrtDevice gpu;
    MrtDevice::Program linear, conv, pool;
    Eres2NetModel projection;
    Conv stem, ds1, ds2, ds3; Aff fuse12, fuse123, fuse1234;
    std::vector<Block> layer1, layer2, layer3, layer4;
    Stage st1, st2, st3, st4;
    unsigned input, pooled, dummy;

    Conv upload(const VpConvLayer& source) {
        const int oc4 = (source.C_out + 3) / 4, ic4 = (source.C_in + 3) / 4;
        const int kernel = source.kH * source.kW, width = ic4 * 4 * kernel;
        std::vector<uint16_t> weights(size_t(width) * oc4 * 4, 0);
        for (int out = 0; out < source.C_out; ++out) for (int in = 0; in < source.C_in; ++in)
            for (int k = 0; k < kernel; ++k) {
                const int column = k * ic4 * 4 + in;
                weights[(size_t(out / 4) * width + column) * 4 + out % 4] =
                    vp_float_to_half(source.w[size_t(out) * source.C_in * kernel + in * kernel + k]);
            }
        std::vector<float> bias(oc4 * 4, 0);
        std::copy(source.b.begin(), source.b.end(), bias.begin());
        return {source.C_out, source.C_in, source.stride,
            gpu.texture(width, oc4, 1, VK_FORMAT_R16G16B16A16_SFLOAT, weights.data()),
            gpu.texture(oc4, 1, 1, VK_FORMAT_R32G32B32A32_SFLOAT, bias.data())};
    }
    Aff upload(const VpAffBlock& source) { return {upload(source.att0), upload(source.att3)}; }
    std::vector<Block> upload(const std::vector<VpRes2Block>& source) {
        std::vector<Block> result;
        for (const auto& block : source) {
            Block item{}; item.conv1 = upload(block.conv1); item.convs0 = upload(block.convs0);
            item.convs1 = upload(block.convs1); item.conv3 = upload(block.conv3);
            item.has_aff = block.has_aff; item.has_shortcut = block.has_shortcut;
            if (item.has_aff) item.aff = upload(block.aff);
            if (item.has_shortcut) item.shortcut = upload(block.shortcut);
            result.push_back(item);
        }
        return result;
    }
    Stage stage(int width, int height, int channels) {
        Stage result{};
        auto target = [&](int groups) { return Target{gpu.texture(width, height * groups, 4, VK_FORMAT_R16G16B16A16_SFLOAT)}; };
        result.a = target(channels); result.b = target(channels); result.fuse = target(channels);
        result.t = target(channels / 2); result.y0 = target(channels / 4); result.y1 = target(channels / 4);
        result.sc = target(channels); result.aff = target(channels / 4);
        return result;
    }
    void init(const Eres2NetModel& model, bool smooth) {
        gpu.init(smooth);
        linear = gpu.program(spv_vp_mrt_linear, sizeof(spv_vp_mrt_linear), 5, 9);
        conv = gpu.program(spv_vp_mrt_conv, sizeof(spv_vp_mrt_conv), 4, 9);
        pool = gpu.program(spv_vp_mrt_pool, sizeof(spv_vp_mrt_pool), 1, 1, false);
        projection.emb_dim = model.emb_dim; projection.pool_dim = model.pool_dim;
        projection.seg1_w = model.seg1_w; projection.seg1_b = model.seg1_b;
        stem = upload(model.stem); layer1 = upload(model.layer1); layer2 = upload(model.layer2);
        layer3 = upload(model.layer3); layer4 = upload(model.layer4);
        ds1 = upload(model.ds1); ds2 = upload(model.ds2); ds3 = upload(model.ds3);
        fuse12 = upload(model.fuse12); fuse123 = upload(model.fuse123); fuse1234 = upload(model.fuse1234);
        dummy = gpu.texture(1, 1, 4, VK_FORMAT_R16G16B16A16_SFLOAT);
        input = gpu.texture(512, 80, 4, VK_FORMAT_R32G32B32A32_SFLOAT);
        pooled = gpu.texture(10, 256, 1, VK_FORMAT_R32G32B32A32_SFLOAT);
        st1 = stage(512, 80, 4); st2 = stage(256, 40, 8);
        st3 = stage(128, 20, 16); st4 = stage(64, 10, 32);
    }
    void run_1x1(unsigned a, unsigned b, unsigned res, Target out, int hin, int hout, int width,
                 const Conv& c, int ac4, int bc4, int act, int add, int aoff, int boff) {
        gpu.draw(linear, {a, b ? b : dummy, res ? res : dummy, c.w, c.b}, out.tex, width, hout * ((c.C_out + 15) / 16),
                 {hin, hout, ac4, bc4, c.stride, act, add, aoff, boff});
    }
    void run_3x3(unsigned a, unsigned b, Target out, int hin, int win, int hout, int width,
                 const Conv& c, int act, int add, int aoff, int boff) {
        gpu.draw(conv, {a, b ? b : dummy, c.w, c.b}, out.tex, width, hout * ((c.C_out + 15) / 16),
                 {hin, win, hout, (c.C_in + 3) / 4, c.stride, act, add, aoff, boff});
    }
    bool run(const float* features, int T, std::vector<float>& embedding);
};

// 网络连接顺序与已经数值验收的OpenGL MRT4一致，各层通过Vulkan图形绘制执行。
bool VoiceprintMrt::Impl::run(const float* features, int T, std::vector<float>& embedding) {
    if (T <= 0 || T > 512) return false;
    std::vector<float> pixels(size_t(80) * T * 4, 0);
    for (int h = 0; h < 80; ++h) for (int w = 0; w < T; ++w) pixels[(size_t(h) * T + w) * 4] = features[size_t(w) * 80 + h];
    gpu.upload(input, T, 80, 1, pixels.data());
    const int H1 = 80, W1 = T, H2 = 40, W2 = (W1 + 1) / 2, H3 = 20, W3 = (W2 + 1) / 2, H4 = 10, W4 = (W3 + 1) / 2;
    auto run_block = [&](const Block& B, Stage& st, unsigned in, Target out, int hin, int win, int hout, int wout) {
        const int sub = B.convs0.C_in / 4, inputs = B.conv1.C_in / 4;
        run_1x1(in, 0, 0, st.t, hin, hout, wout, B.conv1, inputs, 0, 2, 0, 0, 0);
        run_3x3(st.t.tex, 0, st.y0, hout, wout, hout, wout, B.convs0, 2, 0, 0, 0);
        if (B.has_aff) {
            run_1x1(st.y0.tex, st.t.tex, 0, st.aff, hout, hout, wout, B.aff.att0, sub, sub, 3, 0, 0, sub);
            run_1x1(st.aff.tex, st.y0.tex, st.t.tex, st.sc, hout, hout, wout, B.aff.att3, B.aff.att3.C_in / 4, 0, 4, 0, 0, sub);
            run_3x3(st.sc.tex, 0, st.y1, hout, wout, hout, wout, B.convs1, 2, 0, 0, 0);
        } else run_3x3(st.y0.tex, st.t.tex, st.y1, hout, wout, hout, wout, B.convs1, 2, 1, 0, sub);
        unsigned residual = in;
        if (B.has_shortcut) { run_1x1(in, 0, 0, st.sc, hin, hout, wout, B.shortcut, inputs, 0, 0, 0, 0, 0); residual = st.sc.tex; }
        run_1x1(st.y0.tex, st.y1.tex, residual, out, hout, hout, wout, B.conv3, sub, sub, 2, 1, 0, 0);
    };
    auto run_fuse = [&](const Aff& F, Stage& st, unsigned a, unsigned b, Target out, int h, int w) {
        const int c4 = F.att3.C_out / 4;
        run_1x1(a, b, 0, st.aff, h, h, w, F.att0, c4, c4, 3, 0, 0, 0);
        run_1x1(st.aff.tex, a, b, out, h, h, w, F.att3, F.att3.C_in / 4, 0, 4, 0, 0, 0);
    };
    run_3x3(input, 0, st1.a, H1, W1, H1, W1, stem, 1, 0, 0, 0);
    run_block(layer1[0], st1, st1.a.tex, st1.b, H1, W1, H1, W1);
    run_block(layer1[1], st1, st1.b.tex, st1.a, H1, W1, H1, W1);
    run_block(layer1[2], st1, st1.a.tex, st1.fuse, H1, W1, H1, W1);
    run_block(layer2[0], st2, st1.fuse.tex, st2.a, H1, W1, H2, W2);
    run_block(layer2[1], st2, st2.a.tex, st2.b, H2, W2, H2, W2);
    run_block(layer2[2], st2, st2.b.tex, st2.a, H2, W2, H2, W2);
    run_block(layer2[3], st2, st2.a.tex, st2.b, H2, W2, H2, W2);
    run_3x3(st1.fuse.tex, 0, st2.sc, H1, W1, H2, W2, ds1, 0, 0, 0, 0);
    run_fuse(fuse12, st2, st2.b.tex, st2.sc.tex, st2.fuse, H2, W2);
    run_block(layer3[0], st3, st2.b.tex, st3.a, H2, W2, H3, W3);
    run_block(layer3[1], st3, st3.a.tex, st3.b, H3, W3, H3, W3);
    run_block(layer3[2], st3, st3.b.tex, st3.a, H3, W3, H3, W3);
    run_block(layer3[3], st3, st3.a.tex, st3.b, H3, W3, H3, W3);
    run_block(layer3[4], st3, st3.b.tex, st3.a, H3, W3, H3, W3);
    run_block(layer3[5], st3, st3.a.tex, st3.b, H3, W3, H3, W3);
    run_3x3(st2.fuse.tex, 0, st3.sc, H2, W2, H3, W3, ds2, 0, 0, 0, 0);
    run_fuse(fuse123, st3, st3.b.tex, st3.sc.tex, st3.fuse, H3, W3);
    run_block(layer4[0], st4, st3.b.tex, st4.a, H3, W3, H4, W4);
    run_block(layer4[1], st4, st4.a.tex, st4.b, H4, W4, H4, W4);
    run_block(layer4[2], st4, st4.b.tex, st4.a, H4, W4, H4, W4);
    run_3x3(st3.fuse.tex, 0, st4.sc, H3, W3, H4, W4, ds3, 0, 0, 0, 0);
    run_fuse(fuse1234, st4, st4.a.tex, st4.sc.tex, st4.b, H4, W4);
    gpu.draw(pool, {st4.b.tex}, pooled, 10, 256, {W4});
    const auto raw = gpu.read(pooled);
    std::vector<float> stats(10240);
    for (int c4 = 0; c4 < 128; ++c4) for (int h = 0; h < 10; ++h) for (int k = 0; k < 4; ++k) {
        stats[(c4 * 4 + k) * 10 + h] = raw[(c4 * 10 + h) * 4 + k];
        stats[5120 + (c4 * 4 + k) * 10 + h] = raw[((128 + c4) * 10 + h) * 4 + k];
    }
    vp_run_seg1_gemm(projection, stats.data(), embedding); return true;
}
VoiceprintMrt::VoiceprintMrt() = default;
VoiceprintMrt::~VoiceprintMrt() = default;
bool VoiceprintMrt::load(const Eres2NetModel& model, bool smooth) { impl_ = std::make_unique<Impl>(); impl_->init(model, smooth); return true; }
bool VoiceprintMrt::run(const float* input, int frames, std::vector<float>& output) { return impl_ && impl_->run(input, frames, output); }
std::string VoiceprintMrt::device() const { return impl_ ? impl_->gpu.name() : ""; }
}
