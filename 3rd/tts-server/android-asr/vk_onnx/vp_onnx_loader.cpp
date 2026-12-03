#include "vp_onnx_loader.h"

#include <cstdio>
#include <cstring>
#include <cmath>
#include <fcntl.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>
#include <unordered_map>

namespace {

struct PbReader {
    const uint8_t* p;
    const uint8_t* end;
    bool eof() const { return p >= end; }
    uint64_t read_varint() {
        uint64_t res = 0;
        int shift = 0;
        while (p < end) {
            uint8_t b = *p++;
            res |= uint64_t(b & 0x7Fu) << shift;
            if ((b & 0x80u) == 0) break;
            shift += 7;
        }
        return res;
    }
    uint32_t read_fixed32() {
        uint32_t v = 0;
        if (p + 4 <= end) { memcpy(&v, p, 4); p += 4; }
        return v;
    }
    PbReader read_bytes_slice() {
        uint64_t len = read_varint();
        const uint8_t* s = p;
        if (p + len > end) len = end - p;
        p += len;
        return {s, s + len};
    }
    std::string read_string() {
        PbReader s = read_bytes_slice();
        return std::string(reinterpret_cast<const char*>(s.p), s.end - s.p);
    }
    void skip_field(uint32_t wt) {
        switch (wt) {
            case 0: read_varint(); break;
            case 1: p = (p + 8 <= end) ? (p + 8) : end; break;
            case 2: read_bytes_slice(); break;
            case 5: p = (p + 4 <= end) ? (p + 4) : end; break;
            default: p = end; break;
        }
    }
};

struct RawTensor {
    std::vector<int64_t> dims;
    int32_t data_type = 0;
    const uint8_t* raw_ptr = nullptr;
    size_t raw_len = 0;
    std::vector<float> float_data;
    std::string name;

    std::vector<float> to_floats() const {
        if (!float_data.empty()) return float_data;
        if (raw_ptr && raw_len > 0 && data_type == 1) {
            size_t n = raw_len / 4;
            std::vector<float> out(n);
            memcpy(out.data(), raw_ptr, n * 4);
            return out;
        }
        return {};
    }
};

struct RawNode {
    std::vector<std::string> inputs;
    std::string name;
    std::string op_type;
    std::vector<int64_t> strides;
    std::vector<int64_t> pads;
};

void parse_attr(PbReader r, RawNode& node) {
    std::string aname;
    std::vector<int64_t> ints;
    while (!r.eof()) {
        uint64_t tag = r.read_varint();
        uint32_t f = uint32_t(tag >> 3), wt = uint32_t(tag & 7u);
        if (f == 1 && wt == 2) aname = r.read_string();
        else if (f == 8) { // AttributeProto.ints (repeated int64)
            if (wt == 0) ints.push_back(static_cast<int64_t>(r.read_varint()));
            else if (wt == 2) {
                PbReader sub = r.read_bytes_slice();
                while (!sub.eof()) ints.push_back(static_cast<int64_t>(sub.read_varint()));
            } else r.skip_field(wt);
        } else r.skip_field(wt);
    }
    if (aname == "strides") node.strides = std::move(ints);
    else if (aname == "pads") node.pads = std::move(ints);
}

void parse_node(PbReader r, RawNode& node) {
    while (!r.eof()) {
        uint64_t tag = r.read_varint();
        uint32_t f = uint32_t(tag >> 3), wt = uint32_t(tag & 7u);
        if (f == 1 && wt == 2) node.inputs.push_back(r.read_string());
        else if (f == 3 && wt == 2) node.name = r.read_string();
        else if (f == 4 && wt == 2) node.op_type = r.read_string();
        else if (f == 5 && wt == 2) parse_attr(r.read_bytes_slice(), node);
        else r.skip_field(wt);
    }
}

void parse_tensor(PbReader r, RawTensor& t) {
    while (!r.eof()) {
        uint64_t tag = r.read_varint();
        uint32_t f = uint32_t(tag >> 3), wt = uint32_t(tag & 7u);
        if (f == 1) {
            if (wt == 0) t.dims.push_back(static_cast<int64_t>(r.read_varint()));
            else if (wt == 2) {
                PbReader sub = r.read_bytes_slice();
                while (!sub.eof()) t.dims.push_back(static_cast<int64_t>(sub.read_varint()));
            } else r.skip_field(wt);
        } else if (f == 2 && wt == 0) {
            t.data_type = static_cast<int32_t>(r.read_varint());
        } else if (f == 4) {
            if (wt == 5) {
                uint32_t bits = r.read_fixed32();
                float v; memcpy(&v, &bits, 4);
                t.float_data.push_back(v);
            } else if (wt == 2) {
                PbReader sub = r.read_bytes_slice();
                size_t n = (sub.end - sub.p) / 4;
                size_t old = t.float_data.size();
                t.float_data.resize(old + n);
                memcpy(t.float_data.data() + old, sub.p, n * 4);
            } else r.skip_field(wt);
        } else if (f == 8 && wt == 2) {
            t.name = r.read_string();
        } else if (f == 9 && wt == 2) {
            PbReader sub = r.read_bytes_slice();
            t.raw_ptr = sub.p;
            t.raw_len = static_cast<size_t>(sub.end - sub.p);
        } else {
            r.skip_field(wt);
        }
    }
}

} // namespace

uint16_t vp_float_to_half(float f) {
    uint32_t x;
    memcpy(&x, &f, 4);
    uint32_t sign = (x >> 16) & 0x8000u;
    int32_t exp = int32_t((x >> 23) & 0xFFu) - 127 + 15;
    uint32_t mant = x & 0x7FFFFFu;
    if (exp <= 0) {
        if (exp < -10) return static_cast<uint16_t>(sign);
        mant |= 0x800000u;
        uint32_t shift = uint32_t(14 - exp);
        return static_cast<uint16_t>(sign | ((mant + (1u << (shift - 1))) >> shift));
    }
    if (exp >= 31) return static_cast<uint16_t>(sign | 0x7BFFu); // clamp finite max half
    return static_cast<uint16_t>(sign | (uint32_t(exp) << 10) | ((mant + 0x1000u) >> 13));
}

bool load_eres2net_onnx(const std::string& path, Eres2NetModel& out) {
    int fd = open(path.c_str(), O_RDONLY);
    if (fd < 0) { fprintf(stderr, "Cannot open ERes2Net ONNX: %s\n", path.c_str()); return false; }
    struct stat st{};
    if (fstat(fd, &st) != 0 || st.st_size <= 0) { close(fd); return false; }
    size_t fsize = static_cast<size_t>(st.st_size);
    const uint8_t* mapped = static_cast<const uint8_t*>(mmap(nullptr, fsize, PROT_READ, MAP_PRIVATE, fd, 0));
    close(fd);
    if (mapped == MAP_FAILED) return false;

    std::unordered_map<std::string, RawNode> nodes;
    std::unordered_map<std::string, RawTensor> inits;

    PbReader root{mapped, mapped + fsize};
    while (!root.eof()) {
        uint64_t tag = root.read_varint();
        uint32_t f = uint32_t(tag >> 3), wt = uint32_t(tag & 7u);
        if (f == 7 && wt == 2) { // graph
            PbReader gr = root.read_bytes_slice();
            while (!gr.eof()) {
                uint64_t gtag = gr.read_varint();
                uint32_t gf = uint32_t(gtag >> 3), gwt = uint32_t(gtag & 7u);
                if (gf == 1 && gwt == 2) {
                    RawNode n;
                    parse_node(gr.read_bytes_slice(), n);
                    if (n.op_type == "Conv" || n.op_type == "Gemm") {
                        nodes[n.name] = std::move(n);
                    }
                } else if (gf == 5 && gwt == 2) {
                    RawTensor t;
                    parse_tensor(gr.read_bytes_slice(), t);
                    if (!t.name.empty()) inits[t.name] = std::move(t);
                } else {
                    gr.skip_field(gwt);
                }
            }
        } else {
            root.skip_field(wt);
        }
    }

    auto load_conv = [&](const std::string& node_name, VpConvLayer& dst) -> bool {
        auto it = nodes.find(node_name);
        if (it == nodes.end() || it->second.inputs.size() < 2) {
            fprintf(stderr, "Missing Conv node: %s\n", node_name.c_str());
            return false;
        }
        const auto& n = it->second;
        auto wit = inits.find(n.inputs[1]);
        if (wit == inits.end() || wit->second.dims.size() != 4) {
            fprintf(stderr, "Missing Conv weight for %s\n", node_name.c_str());
            return false;
        }
        const auto& wt = wit->second;
        dst.C_out = static_cast<int>(wt.dims[0]);
        dst.C_in = static_cast<int>(wt.dims[1]);
        dst.kH = static_cast<int>(wt.dims[2]);
        dst.kW = static_cast<int>(wt.dims[3]);
        dst.stride = n.strides.empty() ? 1 : static_cast<int>(n.strides[0]);
        dst.pad = n.pads.empty() ? 0 : static_cast<int>(n.pads[0]);
        dst.w = wt.to_floats();
        if (n.inputs.size() >= 3 && !n.inputs[2].empty()) {
            auto bit = inits.find(n.inputs[2]);
            if (bit != inits.end()) dst.b = bit->second.to_floats();
        }
        if (static_cast<int>(dst.b.size()) != dst.C_out) {
            dst.b.assign(static_cast<size_t>(dst.C_out), 0.0f);
        }
        return static_cast<int>(dst.w.size()) == dst.C_out * dst.C_in * dst.kH * dst.kW;
    };

    auto load_aff = [&](const std::string& prefix, VpAffBlock& dst) -> bool {
        return load_conv(prefix + "/local_att/local_att.0/Conv", dst.att0) &&
               load_conv(prefix + "/local_att/local_att.3/Conv", dst.att3);
    };

    auto load_stage = [&](int stage_idx, int num_blocks, bool has_aff, std::vector<VpRes2Block>& blocks) -> bool {
        blocks.resize(static_cast<size_t>(num_blocks));
        for (int b = 0; b < num_blocks; b++) {
            char pfx[64];
            snprintf(pfx, sizeof(pfx), "/layer%d/layer%d.%d", stage_idx, stage_idx, b);
            std::string sp(pfx);
            auto& blk = blocks[static_cast<size_t>(b)];
            blk.has_aff = has_aff;
            blk.has_shortcut = (b == 0);
            if (!load_conv(sp + "/conv1/Conv", blk.conv1)) return false;
            if (!load_conv(sp + "/convs.0/Conv", blk.convs0)) return false;
            if (has_aff && !load_aff(sp + "/fuse_models.0", blk.aff)) return false;
            if (!load_conv(sp + "/convs.1/Conv", blk.convs1)) return false;
            if (!load_conv(sp + "/conv3/Conv", blk.conv3)) return false;
            if (b == 0 && !load_conv(sp + "/shortcut/shortcut.0/Conv", blk.shortcut)) return false;
        }
        return true;
    };

    bool ok = true;
    ok = ok && load_conv("/conv1/Conv", out.stem);
    ok = ok && load_stage(1, 3, false, out.layer1);
    ok = ok && load_stage(2, 4, false, out.layer2);
    ok = ok && load_conv("/layer1_downsample/Conv", out.ds1);
    ok = ok && load_aff("/fuse_mode12", out.fuse12);
    ok = ok && load_stage(3, 6, true, out.layer3);
    ok = ok && load_conv("/layer2_downsample/Conv", out.ds2);
    ok = ok && load_aff("/fuse_mode123", out.fuse123);
    ok = ok && load_stage(4, 3, true, out.layer4);
    ok = ok && load_conv("/layer3_downsample/Conv", out.ds3);
    ok = ok && load_aff("/fuse_mode1234", out.fuse1234);

    // Final /seg_1/Gemm
    if (ok) {
        auto git = nodes.find("/seg_1/Gemm");
        if (git == nodes.end() || git->second.inputs.size() < 3) {
            fprintf(stderr, "Missing /seg_1/Gemm\n");
            ok = false;
        } else {
            const auto& wt = inits[git->second.inputs[1]];
            const auto& bt = inits[git->second.inputs[2]];
            if (wt.dims.size() != 2 || bt.dims.size() != 1) {
                ok = false;
            } else {
                out.emb_dim = static_cast<int>(wt.dims[0]);
                out.pool_dim = static_cast<int>(wt.dims[1]);
                out.seg1_w = wt.to_floats();
                out.seg1_b = bt.to_floats();
                if (static_cast<int>(out.seg1_w.size()) != out.emb_dim * out.pool_dim ||
                    static_cast<int>(out.seg1_b.size()) != out.emb_dim) {
                    ok = false;
                }
            }
        }
    }

    munmap(const_cast<uint8_t*>(mapped), fsize);
    return ok;
}

void vp_run_seg1_gemm(const Eres2NetModel& model, const float* pooled_10240, std::vector<float>& emb_out) {
    const int M = model.emb_dim;
    const int K = model.pool_dim;
    emb_out.resize(static_cast<size_t>(M));
    const float* W = model.seg1_w.data();
    const float* B = model.seg1_b.data();
    for (int i = 0; i < M; i++) {
        const float* wi = W + size_t(i) * K;
        float s0 = 0.0f, s1 = 0.0f, s2 = 0.0f, s3 = 0.0f;
        int k = 0;
        for (; k + 3 < K; k += 4) {
            s0 += wi[k + 0] * pooled_10240[k + 0];
            s1 += wi[k + 1] * pooled_10240[k + 1];
            s2 += wi[k + 2] * pooled_10240[k + 2];
            s3 += wi[k + 3] * pooled_10240[k + 3];
        }
        float sum = B[i] + (s0 + s1) + (s2 + s3);
        for (; k < K; k++) sum += wi[k] * pooled_10240[k];
        emb_out[static_cast<size_t>(i)] = sum;
    }
}
