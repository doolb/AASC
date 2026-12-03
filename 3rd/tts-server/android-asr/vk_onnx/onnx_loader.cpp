#include "onnx_loader.h"

#include <cstdio>
#include <cstring>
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
        if (p + 4 <= end) {
            memcpy(&v, p, 4);
            p += 4;
        }
        return v;
    }

    uint64_t read_fixed64() {
        uint64_t v = 0;
        if (p + 8 <= end) {
            memcpy(&v, p, 8);
            p += 8;
        }
        return v;
    }

    PbReader read_bytes_slice() {
        uint64_t len = read_varint();
        const uint8_t* start = p;
        if (p + len > end) len = end - p;
        p += len;
        return {start, start + len};
    }

    std::string read_string() {
        PbReader s = read_bytes_slice();
        return std::string(reinterpret_cast<const char*>(s.p), s.end - s.p);
    }

    void skip_field(uint32_t wire_type) {
        switch (wire_type) {
            case 0: read_varint(); break;
            case 1: p = (p + 8 <= end) ? (p + 8) : end; break;
            case 2: read_bytes_slice(); break;
            case 5: p = (p + 4 <= end) ? (p + 4) : end; break;
            default: p = end; break;
        }
    }
};

struct OnnxNode {
    std::vector<std::string> inputs;
    std::vector<std::string> outputs;
    std::string name;
    std::string op_type;
};

void parse_node(PbReader r, OnnxNode& node) {
    while (!r.eof()) {
        uint64_t tag = r.read_varint();
        uint32_t field = uint32_t(tag >> 3);
        uint32_t wt = uint32_t(tag & 7u);
        if (field == 1 && wt == 2) node.inputs.push_back(r.read_string());
        else if (field == 2 && wt == 2) node.outputs.push_back(r.read_string());
        else if (field == 3 && wt == 2) node.name = r.read_string();
        else if (field == 4 && wt == 2) node.op_type = r.read_string();
        else r.skip_field(wt);
    }
}

void parse_tensor(PbReader r, TensorView& t) {
    while (!r.eof()) {
        uint64_t tag = r.read_varint();
        uint32_t field = uint32_t(tag >> 3);
        uint32_t wt = uint32_t(tag & 7u);
        if (field == 1) { // dims (repeated int64)
            if (wt == 0) {
                t.dims.push_back(static_cast<int64_t>(r.read_varint()));
            } else if (wt == 2) {
                PbReader sub = r.read_bytes_slice();
                while (!sub.eof()) t.dims.push_back(static_cast<int64_t>(sub.read_varint()));
            } else r.skip_field(wt);
        } else if (field == 2 && wt == 0) { // data_type
            t.data_type = static_cast<int32_t>(r.read_varint());
        } else if (field == 4) { // float_data
            if (wt == 5) {
                uint32_t bits = r.read_fixed32();
                float v;
                memcpy(&v, &bits, 4);
                t.float_data.push_back(v);
            } else if (wt == 2) {
                PbReader sub = r.read_bytes_slice();
                size_t n = (sub.end - sub.p) / 4;
                size_t old = t.float_data.size();
                t.float_data.resize(old + n);
                memcpy(t.float_data.data() + old, sub.p, n * 4);
            } else r.skip_field(wt);
        } else if (field == 5) { // int32_data
            if (wt == 0) {
                t.int32_data.push_back(static_cast<int32_t>(r.read_varint()));
            } else if (wt == 2) {
                PbReader sub = r.read_bytes_slice();
                while (!sub.eof()) t.int32_data.push_back(static_cast<int32_t>(sub.read_varint()));
            } else r.skip_field(wt);
        } else if (field == 8 && wt == 2) { // name
            t.name = r.read_string();
        } else if (field == 9 && wt == 2) { // raw_data
            PbReader sub = r.read_bytes_slice();
            t.raw_ptr = sub.p;
            t.raw_size = sub.end - sub.p;
        } else {
            r.skip_field(wt);
        }
    }
}

void parse_graph(PbReader r, std::vector<OnnxNode>& nodes, std::unordered_map<std::string, TensorView>& inits) {
    while (!r.eof()) {
        uint64_t tag = r.read_varint();
        uint32_t field = uint32_t(tag >> 3);
        uint32_t wt = uint32_t(tag & 7u);
        if (field == 1 && wt == 2) {
            OnnxNode n;
            parse_node(r.read_bytes_slice(), n);
            if (n.op_type != "Constant") {
                nodes.push_back(std::move(n));
            }
        } else if (field == 5 && wt == 2) {
            TensorView tv;
            parse_tensor(r.read_bytes_slice(), tv);
            std::string name = tv.name;
            inits.emplace(std::move(name), std::move(tv));
        } else {
            r.skip_field(wt);
        }
    }
}

uint32_t append_floats(std::vector<float>& params, const float* data, size_t n) {
    // Align to 4 floats (16 bytes / vec4) so vec4 SSBO shaders can index params[off/4] safely
    while (params.size() & 3u) params.push_back(0.0f);
    uint32_t off = static_cast<uint32_t>(params.size());
    params.insert(params.end(), data, data + n);
    return off;
}

// Pack W_u8 [K, N] into uvec4[K/4, N4] where each uvec4 has:
// w.x = pack4(W[k+0, n..n+3]), w.y = pack4(W[k+1, n..n+3]),
// w.z = pack4(W[k+2, n..n+3]), w.w = pack4(W[k+3, n..n+3]).
uint32_t append_packed_u8(std::vector<uint32_t>& w_packed, const uint8_t* w, uint32_t K, uint32_t N, uint8_t zp) {
    uint32_t K4 = K / 4;
    uint32_t N4 = (N + 3) / 4;
    uint32_t uvec4_off = static_cast<uint32_t>(w_packed.size() / 4);
    size_t old_size = w_packed.size();
    w_packed.resize(old_size + size_t(K4) * N4 * 4);
    uint32_t* dst = w_packed.data() + old_size;

    for (uint32_t k4 = 0; k4 < K4; k4++) {
        const uint8_t* r0 = w + size_t(k4 * 4 + 0) * N;
        const uint8_t* r1 = w + size_t(k4 * 4 + 1) * N;
        const uint8_t* r2 = w + size_t(k4 * 4 + 2) * N;
        const uint8_t* r3 = w + size_t(k4 * 4 + 3) * N;
        uint32_t* row_dst = dst + size_t(k4) * N4 * 4;

        uint32_t n4_full = N / 4;
        for (uint32_t n4 = 0; n4 < n4_full; n4++) {
            uint32_t c = n4 * 4;
            uint32_t p0, p1, p2, p3;
            memcpy(&p0, r0 + c, 4);
            memcpy(&p1, r1 + c, 4);
            memcpy(&p2, r2 + c, 4);
            memcpy(&p3, r3 + c, 4);
            row_dst[n4 * 4 + 0] = p0;
            row_dst[n4 * 4 + 1] = p1;
            row_dst[n4 * 4 + 2] = p2;
            row_dst[n4 * 4 + 3] = p3;
        }
        if (n4_full < N4) {
            uint32_t c = n4_full * 4;
            auto pack_tail = [&](const uint8_t* row) -> uint32_t {
                uint8_t b[4] = {zp, zp, zp, zp};
                for (uint32_t j = 0; j < 4 && c + j < N; j++) b[j] = row[c + j];
                uint32_t p;
                memcpy(&p, b, 4);
                return p;
            };
            row_dst[n4_full * 4 + 0] = pack_tail(r0);
            row_dst[n4_full * 4 + 1] = pack_tail(r1);
            row_dst[n4_full * 4 + 2] = pack_tail(r2);
            row_dst[n4_full * 4 + 3] = pack_tail(r3);
        }
    }
    return uvec4_off;
}

// Pack W_u8 [K, N] into uvec4[K/4, N4] for INT8 OpSDot (dotPacked4x8), and compute col_sum[n] = sum_k (W[k,n] - 128):
// Each lane holds 4 consecutive K weights (shifted by ^0x80 -> signed int8 = u8 - 128):
// w.x = pack4_i8(W[k+0..3, n+0]^0x80), w.y = col n+1, w.z = col n+2, w.w = col n+3.
uint32_t append_packed_i8_dot(std::vector<uint32_t>& w_packed, std::vector<float>& params,
                              const uint8_t* w, uint32_t K, uint32_t N, uint8_t zp, uint32_t& col_sum_off) {
    uint32_t K4 = K / 4;
    uint32_t N4 = (N + 3) / 4;
    uint32_t uvec4_off = static_cast<uint32_t>(w_packed.size() / 4);
    size_t old_size = w_packed.size();
    w_packed.resize(old_size + size_t(K4) * N4 * 4);
    uint32_t* dst = w_packed.data() + old_size;
    uint8_t zp_shifted = static_cast<uint8_t>(zp ^ 0x80u);
    std::vector<int32_t> col_sum_i(N, 0);

    for (uint32_t k4 = 0; k4 < K4; k4++) {
        const uint8_t* r0 = w + size_t(k4 * 4 + 0) * N;
        const uint8_t* r1 = w + size_t(k4 * 4 + 1) * N;
        const uint8_t* r2 = w + size_t(k4 * 4 + 2) * N;
        const uint8_t* r3 = w + size_t(k4 * 4 + 3) * N;
        uint32_t* row_dst = dst + size_t(k4) * N4 * 4;

        for (uint32_t n4 = 0; n4 < N4; n4++) {
            uint32_t c0 = n4 * 4;
            for (uint32_t lane = 0; lane < 4; lane++) {
                uint32_t col = c0 + lane;
                uint32_t b0, b1, b2, b3;
                if (col < N) {
                    int32_t s0 = int32_t(r0[col]) - 128;
                    int32_t s1 = int32_t(r1[col]) - 128;
                    int32_t s2 = int32_t(r2[col]) - 128;
                    int32_t s3 = int32_t(r3[col]) - 128;
                    col_sum_i[col] += (s0 + s1 + s2 + s3);
                    b0 = r0[col] ^ 0x80u;
                    b1 = r1[col] ^ 0x80u;
                    b2 = r2[col] ^ 0x80u;
                    b3 = r3[col] ^ 0x80u;
                } else {
                    b0 = b1 = b2 = b3 = zp_shifted;
                }
                row_dst[n4 * 4 + lane] = b0 | (b1 << 8) | (b2 << 16) | (b3 << 24);
            }
        }
    }
    std::vector<float> col_sum_f(N);
    for (uint32_t c = 0; c < N; c++) col_sum_f[c] = static_cast<float>(col_sum_i[c]);
    col_sum_off = append_floats(params, col_sum_f.data(), N);
    return uvec4_off;
}

uint32_t append_packed_tex2d_rgba8(std::vector<uint32_t>& w_packed, const uint8_t* w, uint32_t K, uint32_t N, uint8_t zp) {
    uint32_t N4 = (N + 3) / 4;
    uint32_t texel_off = static_cast<uint32_t>(w_packed.size());
    size_t old_size = w_packed.size();
    w_packed.resize(old_size + size_t(K) * N4);
    uint8_t* dst = reinterpret_cast<uint8_t*>(w_packed.data() + old_size);

    if ((N & 3u) == 0u) {
        memcpy(dst, w, size_t(K) * N);
    } else {
        size_t row_dst_bytes = size_t(N4) * 4;
        for (uint32_t k = 0; k < K; k++) {
            uint8_t* row_dst = dst + size_t(k) * row_dst_bytes;
            memcpy(row_dst, w + size_t(k) * N, N);
            for (size_t j = N; j < row_dst_bytes; j++) row_dst[j] = zp;
        }
    }
    return texel_off;
}

} // namespace

float TensorView::scalar_float() const {
    if (!float_data.empty()) return float_data[0];
    if (raw_ptr && raw_size >= 4) {
        float v;
        memcpy(&v, raw_ptr, 4);
        return v;
    }
    return 0.0f;
}

uint8_t TensorView::scalar_uint8() const {
    if (!int32_data.empty()) return static_cast<uint8_t>(int32_data[0]);
    if (raw_ptr && raw_size >= 1) return raw_ptr[0];
    return 0;
}

const float* TensorView::as_float_ptr() const {
    if (!float_data.empty()) return float_data.data();
    return reinterpret_cast<const float*>(raw_ptr);
}

const uint8_t* TensorView::as_uint8_ptr() const {
    return raw_ptr;
}

size_t TensorView::numel() const {
    size_t n = 1;
    for (int64_t d : dims) n *= size_t(d);
    return n;
}

bool load_sensevoice_onnx(const std::string& path, SenseVoiceModel& model, WeightPackMode pack_mode) {
    int fd = open(path.c_str(), O_RDONLY);
    if (fd < 0) {
        fprintf(stderr, "Failed to open ONNX file: %s\n", path.c_str());
        return false;
    }
    struct stat st{};
    if (fstat(fd, &st) != 0) {
        close(fd);
        return false;
    }
    size_t fsize = static_cast<size_t>(st.st_size);
    const uint8_t* mapped = static_cast<const uint8_t*>(mmap(nullptr, fsize, PROT_READ, MAP_PRIVATE, fd, 0));
    close(fd);
    if (mapped == MAP_FAILED) {
        fprintf(stderr, "mmap failed for %s\n", path.c_str());
        return false;
    }

    std::vector<OnnxNode> nodes;
    nodes.reserve(8000);
    std::unordered_map<std::string, TensorView> inits;
    inits.reserve(2048);

    PbReader root{mapped, mapped + fsize};
    while (!root.eof()) {
        uint64_t tag = root.read_varint();
        uint32_t field = uint32_t(tag >> 3);
        uint32_t wt = uint32_t(tag & 7u);
        if (field == 7 && wt == 2) { // ModelProto.graph
            parse_graph(root.read_bytes_slice(), nodes, inits);
        } else if (field == 14 && wt == 2) { // ModelProto.metadata_props (StringStringEntryProto)
            PbReader sub = root.read_bytes_slice();
            std::string k, v;
            while (!sub.eof()) {
                uint64_t stag = sub.read_varint();
                uint32_t sf = uint32_t(stag >> 3);
                uint32_t swt = uint32_t(stag & 7u);
                if (sf == 1 && swt == 2) k = sub.read_string();
                else if (sf == 2 && swt == 2) v = sub.read_string();
                else sub.skip_field(swt);
            }
            auto parse_csv_floats = [](const std::string& s) {
                std::vector<float> out;
                out.reserve(560);
                const char* p = s.c_str();
                while (*p) {
                    while (*p == ' ' || *p == ',' || *p == '\t' || *p == '\n') p++;
                    if (!*p) break;
                    char* endp = nullptr;
                    float val = strtof(p, &endp);
                    if (endp == p) break;
                    out.push_back(val);
                    p = endp;
                }
                return out;
            };
            if (k == "lfr_window_size") model.meta.lfr_window_size = atoi(v.c_str());
            else if (k == "lfr_window_shift") model.meta.lfr_window_shift = atoi(v.c_str());
            else if (k == "normalize_samples") model.meta.normalize_samples = atoi(v.c_str());
            else if (k == "neg_mean") model.meta.neg_mean = parse_csv_floats(v);
            else if (k == "inv_stddev") model.meta.inv_stddev = parse_csv_floats(v);
            else if (k == "lang_auto") model.meta.lang_auto = atoi(v.c_str());
            else if (k == "lang_zh") model.meta.lang_zh = atoi(v.c_str());
            else if (k == "lang_en") model.meta.lang_en = atoi(v.c_str());
            else if (k == "lang_yue") model.meta.lang_yue = atoi(v.c_str());
            else if (k == "lang_ja") model.meta.lang_ja = atoi(v.c_str());
            else if (k == "lang_ko") model.meta.lang_ko = atoi(v.c_str());
            else if (k == "with_itn") model.meta.with_itn = atoi(v.c_str());
            else if (k == "without_itn") model.meta.without_itn = atoi(v.c_str());
        } else {
            root.skip_field(wt);
        }
    }

    // Build fast producer/consumer maps over the ONNX graph
    std::unordered_map<std::string, const OnnxNode*> producer;
    std::unordered_map<std::string, std::vector<const OnnxNode*>> consumers;
    producer.reserve(nodes.size() * 2);
    consumers.reserve(nodes.size() * 2);
    for (const auto& n : nodes) {
        for (const auto& o : n.outputs) producer[o] = &n;
        for (const auto& i : n.inputs) consumers[i].push_back(&n);
    }

    // Reserve GPU staging vectors (approx 224 MB uint8 weights + 3 MB float params)
    model.w_packed.clear();
    model.w_packed.reserve(60 * 1024 * 1024);
    model.w_tex_descs.clear();
    model.w_tex_descs.reserve(281);
    model.params.clear();
    model.params.reserve(1024 * 1024);

    // 1. Discover embed.weight from Gather(embed, language)
    bool found_embed = false;
    for (const auto& n : nodes) {
        if (n.op_type == "Gather" && n.inputs.size() >= 2 && n.inputs[1] == "language") {
            auto it = inits.find(n.inputs[0]);
            if (it != inits.end()) {
                model.embed_off = append_floats(model.params, it->second.as_float_ptr(), it->second.numel());
                found_embed = true;
                break;
            }
        }
    }
    if (!found_embed) {
        fprintf(stderr, "ONNX graph missing embed.weight Gather node\n");
        // Pad params tail to vec4 boundary for safe vec4 SSBO reads in Graphics shaders
    while (model.params.size() & 3u) model.params.push_back(0.0f);

    munmap(const_cast<uint8_t*>(mapped), fsize);
        return false;
    }

    // 2. Discover all LayerNorms in topological order: Sqrt -> Div -> Mul(gamma) -> Add(beta)
    std::vector<LayerNormDesc> all_lns;
    all_lns.reserve(142);
    for (const auto& n : nodes) {
        if (n.op_type != "Sqrt") continue;
        auto it_div = consumers.find(n.outputs[0]);
        if (it_div == consumers.end() || it_div->second.empty()) continue;
        const OnnxNode* div_n = it_div->second[0];
        auto it_mul = consumers.find(div_n->outputs[0]);
        if (it_mul == consumers.end() || it_mul->second.empty()) continue;
        const OnnxNode* mul_n = it_mul->second[0];
        auto it_add = consumers.find(mul_n->outputs[0]);
        if (it_add == consumers.end() || it_add->second.empty()) continue;
        const OnnxNode* add_n = it_add->second[0];

        const std::string& g_name = inits.count(mul_n->inputs[1]) ? mul_n->inputs[1] : mul_n->inputs[0];
        const std::string& b_name = inits.count(add_n->inputs[1]) ? add_n->inputs[1] : add_n->inputs[0];
        const TensorView& g_t = inits.at(g_name);
        const TensorView& b_t = inits.at(b_name);

        LayerNormDesc ln;
        ln.D = static_cast<uint32_t>(g_t.numel());
        ln.gamma_off = append_floats(model.params, g_t.as_float_ptr(), ln.D);
        ln.beta_off = append_floats(model.params, b_t.as_float_ptr(), ln.D);
        ln.eps = 1e-5f;
        all_lns.push_back(ln);
    }

    // 3. Discover all QuantLinears in topological order:
    //    MatMulInteger -> Cast -> Mul(scales_mul) -> Add(bias)
    std::vector<QLinearDesc> all_qls;
    all_qls.reserve(281);
    for (const auto& n : nodes) {
        if (n.op_type != "MatMulInteger") continue;
        const TensorView& w_t = inits.at(n.inputs[1]);
        const TensorView& zp_t = inits.at(n.inputs[3]);

        const OnnxNode* cast_n = consumers.at(n.outputs[0])[0];
        const OnnxNode* mul_n = consumers.at(cast_n->outputs[0])[0];
        const OnnxNode* scale_mul_n = producer.at(mul_n->inputs[1]);
        const std::string& s_name = inits.count(scale_mul_n->inputs[1]) ? scale_mul_n->inputs[1] : scale_mul_n->inputs[0];
        const TensorView& s_t = inits.at(s_name);

        const OnnxNode* add_n = consumers.at(mul_n->outputs[0])[0];
        const std::string& bias_name = inits.count(add_n->inputs[0]) ? add_n->inputs[0] : add_n->inputs[1];
        const TensorView& bias_t = inits.at(bias_name);

        QLinearDesc ql;
        ql.K = static_cast<uint32_t>(w_t.dims[0]);
        ql.N = static_cast<uint32_t>(w_t.dims[1]);
        ql.N4 = (ql.N + 3) / 4;
        uint8_t zp = zp_t.scalar_uint8();
        float scale = s_t.scalar_float();
        ql.scale255 = 255.0f * scale;
        ql.zp_norm = float(zp) / 255.0f;
        ql.w_scale = scale;
        ql.w_zp_shift = -float(int(zp) - 128);
        ql.tex_idx = static_cast<uint32_t>(all_qls.size());
        if (pack_mode == WeightPackMode::SSBO_INT8_DOT) {
            ql.w_off = append_packed_i8_dot(model.w_packed, model.params, w_t.as_uint8_ptr(), ql.K, ql.N, zp, ql.col_sum_off);
        } else if (pack_mode == WeightPackMode::TEX_2D_RGBA8) {
            ql.w_off = append_packed_tex2d_rgba8(model.w_packed, w_t.as_uint8_ptr(), ql.K, ql.N, zp);
            model.w_tex_descs.push_back({ql.N4, ql.K, ql.w_off});
        } else {
            ql.w_off = append_packed_u8(model.w_packed, w_t.as_uint8_ptr(), ql.K, ql.N, zp);
        }
        ql.bias_off = append_floats(model.params, bias_t.as_float_ptr(), ql.N);
        all_qls.push_back(ql);
    }

    // 4. Discover all FSMN depthwise Conv1D weights in topological order
    // Transpose [512, 11] -> [11, 512] so GPU fsmn_conv can read coalesced vec4 across channels!
    std::vector<uint32_t> all_fsmn;
    all_fsmn.reserve(70);
    std::vector<float> fsmn_t(11 * 512);
    for (const auto& n : nodes) {
        if (n.op_type != "Conv") continue;
        const TensorView& w_t = inits.at(n.inputs[1]);
        const float* src = w_t.as_float_ptr();
        for (int c = 0; c < 512; c++) {
            for (int k = 0; k < 11; k++) {
                fsmn_t[k * 512 + c] = src[c * 11 + k];
            }
        }
        all_fsmn.push_back(append_floats(model.params, fsmn_t.data(), fsmn_t.size()));
    }

    // Pad params tail to vec4 boundary for safe vec4 SSBO reads in Graphics shaders
    while (model.params.size() & 3u) model.params.push_back(0.0f);

    munmap(const_cast<uint8_t*>(mapped), fsize);

    if (all_lns.size() != 142 || all_qls.size() != 281 || all_fsmn.size() != 70) {
        fprintf(stderr, "Unexpected ONNX topology: LNs=%zu (expected 142), QLs=%zu (expected 281), Convs=%zu (expected 70)\n",
                all_lns.size(), all_qls.size(), all_fsmn.size());
        return false;
    }

    // Bind into 50 encoder layers + after_norm + 20 tp_encoder layers + tp_norm + ctc_lo
    model.encoders.resize(50);
    for (int i = 0; i < 50; i++) {
        auto& L = model.encoders[i];
        L.norm1 = all_lns[2 * i + 0];
        L.norm2 = all_lns[2 * i + 1];
        L.qkv = all_qls[4 * i + 0];
        L.out = all_qls[4 * i + 1];
        L.ff1 = all_qls[4 * i + 2];
        L.ff2 = all_qls[4 * i + 3];
        L.fsmn_w_off = all_fsmn[i];
        L.has_attn_residual = (i > 0); // encoders0.0 projects 560 -> 512 without residual
    }
    model.after_norm = all_lns[100];

    model.tp_encoders.resize(20);
    for (int i = 0; i < 20; i++) {
        auto& L = model.tp_encoders[i];
        L.norm1 = all_lns[101 + 2 * i + 0];
        L.norm2 = all_lns[101 + 2 * i + 1];
        L.qkv = all_qls[4 * (50 + i) + 0];
        L.out = all_qls[4 * (50 + i) + 1];
        L.ff1 = all_qls[4 * (50 + i) + 2];
        L.ff2 = all_qls[4 * (50 + i) + 3];
        L.fsmn_w_off = all_fsmn[50 + i];
        L.has_attn_residual = true;
    }
    model.tp_norm = all_lns[141];
    model.ctc_lo = all_qls[280];

    return true;
}
