#include "qwen35_vit_loader.h"
#include <MNN_generated.h>

#include <cmath>
#include <cstdio>
#include <cstring>
#include <fcntl.h>
#include <fstream>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>

namespace {

bool parse_vit_q4(const MNN::Op* op, const uint8_t* wbase, size_t wsize, VitQ4Linear& out) {
    auto* c = op->main_as_Convolution2D();
    if (!c || !c->common() || !c->external() || c->external()->size() < 4) return false;
    out.in_c = c->common()->inputCount();
    out.out_c = c->common()->outputCount();
    uint64_t ext_off = static_cast<uint64_t>(c->external()->Get(0));
    uint64_t ext_w   = static_cast<uint64_t>(c->external()->Get(1));
    uint64_t ext_a   = static_cast<uint64_t>(c->external()->Get(2));
    uint64_t ext_b   = static_cast<uint64_t>(c->external()->Get(3));

    uint64_t expected_q4 = static_cast<uint64_t>(out.out_c) * static_cast<uint64_t>(out.in_c) / 2;
    if (ext_w < expected_q4) return false;
    uint64_t header_bytes = ext_w - expected_q4;
    out.q4_off = ext_off + header_bytes;
    out.q4_bytes = expected_q4;
    out.alpha_off = ext_off + ext_w;
    out.alpha_bytes = ext_a;
    out.bias_off = ext_off + ext_w + ext_a;
    out.bias_bytes = ext_b;
    out.q_a_min = (c->quanParameter() ? c->quanParameter()->aMin() : -8);

    // 根据 alpha 字节数推断 block_size 与 FP32/FP16 存储格式
    uint64_t bytes_per_out = ext_a / static_cast<uint64_t>(out.out_c);
    if (bytes_per_out * 128 == static_cast<uint64_t>(out.in_c) * 8) {
        out.block_size = 128;
        out.alpha_fp16 = false;
    } else if (bytes_per_out * 64 == static_cast<uint64_t>(out.in_c) * 8) {
        out.block_size = 64;
        out.alpha_fp16 = false;
    } else if (bytes_per_out * 128 == static_cast<uint64_t>(out.in_c) * 4) {
        out.block_size = 128;
        out.alpha_fp16 = true;
    } else if (bytes_per_out * 64 == static_cast<uint64_t>(out.in_c) * 4) {
        out.block_size = 64;
        out.alpha_fp16 = true;
    } else {
        fprintf(stderr, "[vit_loader] unexpected alpha size %llu for %dx%d\n",
                (unsigned long long)ext_a, out.in_c, out.out_c);
        return false;
    }

    if (out.bias_off + out.bias_bytes > wsize) return false;
    (void)wbase;
    return true;
}

bool parse_vit_ln(const MNN::Op* op, const uint8_t* wbase, size_t wsize, VitLayerNorm& out) {
    auto* ln = op->main_as_LayerNorm();
    if (!ln || !ln->external() || ln->external()->size() < 3) return false;
    out.eps = ln->epsilon();
    uint64_t off = static_cast<uint64_t>(ln->external()->Get(0));
    uint64_t g_bytes = static_cast<uint64_t>(ln->external()->Get(1));
    uint64_t b_bytes = static_cast<uint64_t>(ln->external()->Get(2));
    if (off + g_bytes + b_bytes > wsize || g_bytes != b_bytes || (g_bytes % 4) != 0) return false;
    out.dim = static_cast<int>(g_bytes / 4);
    out.gamma.resize(out.dim);
    out.beta.resize(out.dim);
    std::memcpy(out.gamma.data(), wbase + off, g_bytes);
    std::memcpy(out.beta.data(), wbase + off + g_bytes, b_bytes);
    return true;
}

} // namespace

Qwen35VitModel::~Qwen35VitModel() {
    unload();
}

void Qwen35VitModel::unload() {
    if (weight_base && weight_base != MAP_FAILED) {
        munmap(const_cast<uint8_t*>(weight_base), weight_size);
    }
    weight_base = nullptr;
    weight_size = 0;
    if (weight_fd >= 0) {
        close(weight_fd);
        weight_fd = -1;
    }
}

bool Qwen35VitModel::load(const std::string& model_dir) {
    unload();
    const std::string mnn_path = model_dir + "/visual.mnn";
    const std::string w_path   = model_dir + "/visual.mnn.weight";

    std::ifstream mf(mnn_path, std::ios::binary);
    if (!mf) {
        fprintf(stderr, "[vit_loader] cannot open %s\n", mnn_path.c_str());
        return false;
    }
    std::vector<uint8_t> buf((std::istreambuf_iterator<char>(mf)), {});
    auto* net = MNN::GetNet(buf.data());
    if (!net || !net->oplists()) {
        fprintf(stderr, "[vit_loader] invalid FlatBuffers net in %s\n", mnn_path.c_str());
        return false;
    }

    weight_fd = open(w_path.c_str(), O_RDONLY);
    if (weight_fd < 0) {
        fprintf(stderr, "[vit_loader] cannot open %s\n", w_path.c_str());
        return false;
    }
    struct stat st{};
    if (fstat(weight_fd, &st) != 0 || st.st_size <= 0) {
        unload();
        return false;
    }
    weight_size = static_cast<size_t>(st.st_size);
    void* mapped = mmap(nullptr, weight_size, PROT_READ, MAP_PRIVATE, weight_fd, 0);
    if (mapped == MAP_FAILED) {
        unload();
        return false;
    }
    weight_base = static_cast<const uint8_t*>(mapped);

    std::vector<const MNN::Op*> convs;
    std::vector<const MNN::Op*> lns;
    inv_freq.clear();
    pos_embed.clear();

    for (unsigned i = 0; i < net->oplists()->size(); ++i) {
        const auto* op = net->oplists()->Get(i);
        if (op->type() == MNN::OpType_Convolution) {
            convs.push_back(op);
        } else if (op->type() == MNN::OpType_LayerNorm) {
            lns.push_back(op);
        } else if (op->type() == MNN::OpType_Const) {
            std::string nm = op->name() ? op->name()->c_str() : "";
            auto* b = op->main_as_Blob();
            if (!b) continue;
            if (nm == "visual.pos_embed.weight" && b->external() && b->external()->size() >= 2) {
                uint64_t off = static_cast<uint64_t>(b->external()->Get(0));
                uint64_t sz  = static_cast<uint64_t>(b->external()->Get(1));
                if (off + sz <= weight_size && sz == kPosGrid * kPosGrid * kDim * 4) {
                    pos_embed.resize(sz / 4);
                    std::memcpy(pos_embed.data(), weight_base + off, sz);
                }
            } else if (nm == "/rotary/Constant_1_output_0" && b->float32s() && b->float32s()->size() == 16) {
                inv_freq.resize(16);
                for (int k = 0; k < 16; ++k) inv_freq[k] = b->float32s()->Get(k);
            }
        }
    }

    if (convs.size() != 1 + kNumBlocks * 6 + 2 || lns.size() != kNumBlocks * 2 + 1) {
        fprintf(stderr, "[vit_loader] unexpected topology: convs=%zu lns=%zu\n", convs.size(), lns.size());
        unload();
        return false;
    }
    if (pos_embed.size() != kPosGrid * kPosGrid * kDim) {
        fprintf(stderr, "[vit_loader] missing visual.pos_embed.weight\n");
        unload();
        return false;
    }
    if (inv_freq.size() != 16) {
        inv_freq.resize(16);
        for (int k = 0; k < 16; ++k) inv_freq[k] = std::pow(10000.0f, -float(2 * k) / 32.0f);
    }

    // 按固定拓扑顺序装填权重：conv[0]=patch_embed, conv[1..72]=12*6 blocks, conv[73..74]=merger
    if (!parse_vit_q4(convs[0], weight_base, weight_size, patch_embed)) return false;
    for (int b = 0; b < kNumBlocks; ++b) {
        if (!parse_vit_ln(lns[b * 2], weight_base, weight_size, blocks[b].norm1)) return false;
        if (!parse_vit_ln(lns[b * 2 + 1], weight_base, weight_size, blocks[b].norm2)) return false;
        int c0 = 1 + b * 6;
        if (!parse_vit_q4(convs[c0 + 0], weight_base, weight_size, blocks[b].q_proj)) return false;
        if (!parse_vit_q4(convs[c0 + 1], weight_base, weight_size, blocks[b].k_proj)) return false;
        if (!parse_vit_q4(convs[c0 + 2], weight_base, weight_size, blocks[b].v_proj)) return false;
        if (!parse_vit_q4(convs[c0 + 3], weight_base, weight_size, blocks[b].o_proj)) return false;
        if (!parse_vit_q4(convs[c0 + 4], weight_base, weight_size, blocks[b].fc1)) return false;
        if (!parse_vit_q4(convs[c0 + 5], weight_base, weight_size, blocks[b].fc2)) return false;
    }
    if (!parse_vit_ln(lns[kNumBlocks * 2], weight_base, weight_size, merger_norm)) return false;
    if (!parse_vit_q4(convs[1 + kNumBlocks * 6 + 0], weight_base, weight_size, merger_fc1)) return false;
    if (!parse_vit_q4(convs[1 + kNumBlocks * 6 + 1], weight_base, weight_size, merger_fc2)) return false;

    return true;
}
