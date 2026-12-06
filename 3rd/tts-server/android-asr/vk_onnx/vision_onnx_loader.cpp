#include "vision_onnx_loader.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <fstream>
#include <unordered_set>

namespace {

// 轻量零依赖 Protobuf 读取器
struct PbReader {
    const uint8_t* p;
    const uint8_t* end;

    bool eof() const { return p >= end; }

    bool read_varint(uint64_t& out) {
        out = 0;
        int shift = 0;
        while (p < end && shift < 64) {
            uint8_t b = *p++;
            out |= uint64_t(b & 0x7Fu) << shift;
            if ((b & 0x80u) == 0) return true;
            shift += 7;
        }
        return false;
    }

    bool read_u32(uint32_t& out) {
        if (end - p < 4) return false;
        std::memcpy(&out, p, 4);
        p += 4;
        return true;
    }

    bool read_u64(uint64_t& out) {
        if (end - p < 8) return false;
        std::memcpy(&out, p, 8);
        p += 8;
        return true;
    }

    bool read_bytes(const uint8_t*& ptr, size_t& len) {
        uint64_t n = 0;
        if (!read_varint(n) || uint64_t(end - p) < n) return false;
        ptr = p;
        len = static_cast<size_t>(n);
        p += n;
        return true;
    }

    bool skip_field(uint32_t wire) {
        uint64_t v = 0;
        const uint8_t* bp = nullptr;
        size_t bl = 0;
        if (wire == 0) return read_varint(v);
        if (wire == 1) return read_u64(v);
        if (wire == 2) return read_bytes(bp, bl);
        if (wire == 5) { uint32_t u = 0; return read_u32(u); }
        return false;
    }
};

float fp16_to_fp32(uint16_t h) {
    uint32_t s = uint32_t(h & 0x8000u) << 16;
    uint32_t e = (h >> 10) & 0x1Fu;
    uint32_t m = h & 0x03FFu;
    uint32_t bits = 0;
    if (e == 0) {
        if (m == 0) bits = s;
        else {
            e = 1;
            while ((m & 0x0400u) == 0) { m <<= 1; e--; }
            m &= 0x03FFu;
            bits = s | ((e + 127 - 15) << 23) | (m << 13);
        }
    } else if (e == 31) {
        bits = s | 0x7F800000u | (m << 13);
    } else {
        bits = s | ((e + 127 - 15) << 23) | (m << 13);
    }
    float out = 0.0f;
    std::memcpy(&out, &bits, 4);
    return out;
}

bool parse_tensor_proto(const uint8_t* data, size_t len, VisionTensorData& t) {
    PbReader r{data, data + len};
    const uint8_t* raw_ptr = nullptr;
    size_t raw_len = 0;
    while (!r.eof()) {
        uint64_t tag = 0;
        if (!r.read_varint(tag)) return false;
        uint32_t field = uint32_t(tag >> 3);
        uint32_t wire  = uint32_t(tag & 7u);
        if (field == 1) { // dims
            if (wire == 0) {
                uint64_t v = 0;
                if (!r.read_varint(v)) return false;
                t.dims.push_back(static_cast<int64_t>(v));
            } else if (wire == 2) {
                const uint8_t* bp = nullptr; size_t bl = 0;
                if (!r.read_bytes(bp, bl)) return false;
                PbReader pr{bp, bp + bl};
                while (!pr.eof()) {
                    uint64_t v = 0;
                    if (!pr.read_varint(v)) return false;
                    t.dims.push_back(static_cast<int64_t>(v));
                }
            } else if (!r.skip_field(wire)) return false;
        } else if (field == 2 && wire == 0) { // data_type
            uint64_t v = 0;
            if (!r.read_varint(v)) return false;
            t.data_type = static_cast<int32_t>(v);
        } else if (field == 4) { // float_data
            if (wire == 5) {
                uint32_t u = 0;
                if (!r.read_u32(u)) return false;
                float f = 0; std::memcpy(&f, &u, 4);
                t.f32.push_back(f);
            } else if (wire == 2) {
                const uint8_t* bp = nullptr; size_t bl = 0;
                if (!r.read_bytes(bp, bl)) return false;
                size_t cnt = bl / 4;
                size_t old = t.f32.size();
                t.f32.resize(old + cnt);
                std::memcpy(t.f32.data() + old, bp, cnt * 4);
            } else if (!r.skip_field(wire)) return false;
        } else if (field == 5) { // int32_data
            if (wire == 0) {
                uint64_t v = 0;
                if (!r.read_varint(v)) return false;
                t.i64.push_back(static_cast<int32_t>(v));
            } else if (wire == 2) {
                const uint8_t* bp = nullptr; size_t bl = 0;
                if (!r.read_bytes(bp, bl)) return false;
                PbReader pr{bp, bp + bl};
                while (!pr.eof()) {
                    uint64_t v = 0;
                    if (!pr.read_varint(v)) return false;
                    t.i64.push_back(static_cast<int32_t>(v));
                }
            } else if (!r.skip_field(wire)) return false;
        } else if (field == 7) { // int64_data
            if (wire == 0) {
                uint64_t v = 0;
                if (!r.read_varint(v)) return false;
                t.i64.push_back(static_cast<int64_t>(v));
            } else if (wire == 2) {
                const uint8_t* bp = nullptr; size_t bl = 0;
                if (!r.read_bytes(bp, bl)) return false;
                PbReader pr{bp, bp + bl};
                while (!pr.eof()) {
                    uint64_t v = 0;
                    if (!pr.read_varint(v)) return false;
                    t.i64.push_back(static_cast<int64_t>(v));
                }
            } else if (!r.skip_field(wire)) return false;
        } else if (field == 8 && wire == 2) { // name
            const uint8_t* bp = nullptr; size_t bl = 0;
            if (!r.read_bytes(bp, bl)) return false;
            t.name.assign(reinterpret_cast<const char*>(bp), bl);
        } else if (field == 9 && wire == 2) { // raw_data
            if (!r.read_bytes(raw_ptr, raw_len)) return false;
        } else {
            if (!r.skip_field(wire)) return false;
        }
    }

    if (raw_ptr && raw_len > 0) {
        if (t.data_type == 1) { // FLOAT32
            size_t cnt = raw_len / 4;
            t.f32.resize(cnt);
            std::memcpy(t.f32.data(), raw_ptr, cnt * 4);
        } else if (t.data_type == 10) { // FLOAT16
            size_t cnt = raw_len / 2;
            t.f32.resize(cnt);
            const uint16_t* hp = reinterpret_cast<const uint16_t*>(raw_ptr);
            for (size_t i = 0; i < cnt; ++i) t.f32[i] = fp16_to_fp32(hp[i]);
        } else if (t.data_type == 7) { // INT64
            size_t cnt = raw_len / 8;
            t.i64.resize(cnt);
            std::memcpy(t.i64.data(), raw_ptr, cnt * 8);
            t.f32.resize(cnt);
            for (size_t i = 0; i < cnt; ++i) t.f32[i] = static_cast<float>(t.i64[i]);
        } else if (t.data_type == 6) { // INT32
            size_t cnt = raw_len / 4;
            t.i64.resize(cnt);
            t.f32.resize(cnt);
            const int32_t* ip = reinterpret_cast<const int32_t*>(raw_ptr);
            for (size_t i = 0; i < cnt; ++i) {
                t.i64[i] = ip[i];
                t.f32[i] = static_cast<float>(ip[i]);
            }
        }
    } else if (!t.i64.empty() && t.f32.empty()) {
        t.f32.resize(t.i64.size());
        for (size_t i = 0; i < t.i64.size(); ++i) t.f32[i] = static_cast<float>(t.i64[i]);
    }
    return true;
}

bool parse_value_info(const uint8_t* data, size_t len, VisionGraphIO& io) {
    PbReader r{data, data + len};
    while (!r.eof()) {
        uint64_t tag = 0;
        if (!r.read_varint(tag)) return false;
        uint32_t field = uint32_t(tag >> 3);
        uint32_t wire  = uint32_t(tag & 7u);
        if (field == 1 && wire == 2) {
            const uint8_t* bp = nullptr; size_t bl = 0;
            if (!r.read_bytes(bp, bl)) return false;
            io.name.assign(reinterpret_cast<const char*>(bp), bl);
        } else if (field == 2 && wire == 2) { // TypeProto -> tensor_type(1) -> shape(2) -> dim(1)
            const uint8_t* tp = nullptr; size_t tl = 0;
            if (!r.read_bytes(tp, tl)) return false;
            PbReader tr{tp, tp + tl};
            while (!tr.eof()) {
                uint64_t tt = 0; if (!tr.read_varint(tt)) return false;
                if ((tt >> 3) == 1 && (tt & 7u) == 2) {
                    const uint8_t* ttp = nullptr; size_t ttl = 0;
                    if (!tr.read_bytes(ttp, ttl)) return false;
                    PbReader ttr{ttp, ttp + ttl};
                    while (!ttr.eof()) {
                        uint64_t st = 0; if (!ttr.read_varint(st)) return false;
                        if ((st >> 3) == 2 && (st & 7u) == 2) {
                            const uint8_t* sp = nullptr; size_t sl = 0;
                            if (!ttr.read_bytes(sp, sl)) return false;
                            PbReader sr{sp, sp + sl};
                            while (!sr.eof()) {
                                uint64_t dt = 0; if (!sr.read_varint(dt)) return false;
                                if ((dt >> 3) == 1 && (dt & 7u) == 2) {
                                    const uint8_t* dp = nullptr; size_t dl = 0;
                                    if (!sr.read_bytes(dp, dl)) return false;
                                    PbReader dr{dp, dp + dl};
                                    int64_t dim_val = -1;
                                    while (!dr.eof()) {
                                        uint64_t dft = 0; if (!dr.read_varint(dft)) return false;
                                        if ((dft >> 3) == 1 && (dft & 7u) == 0) {
                                            uint64_t dv = 0; if (!dr.read_varint(dv)) return false;
                                            dim_val = static_cast<int64_t>(dv);
                                        } else if (!dr.skip_field(uint32_t(dft & 7u))) return false;
                                    }
                                    io.dims.push_back(dim_val);
                                } else if (!sr.skip_field(uint32_t(dt & 7u))) return false;
                            }
                        } else if (!ttr.skip_field(uint32_t(st & 7u))) return false;
                    }
                } else if (!tr.skip_field(uint32_t(tt & 7u))) return false;
            }
        } else {
            if (!r.skip_field(wire)) return false;
        }
    }
    return true;
}

bool parse_node_proto(const uint8_t* data, size_t len, VisionNode& node,
                      bool& has_const_tensor, VisionTensorData& const_tensor) {
    PbReader r{data, data + len};
    has_const_tensor = false;
    while (!r.eof()) {
        uint64_t tag = 0;
        if (!r.read_varint(tag)) return false;
        uint32_t field = uint32_t(tag >> 3);
        uint32_t wire  = uint32_t(tag & 7u);
        if (field == 1 && wire == 2) {
            const uint8_t* bp = nullptr; size_t bl = 0;
            if (!r.read_bytes(bp, bl)) return false;
            node.inputs.emplace_back(reinterpret_cast<const char*>(bp), bl);
        } else if (field == 2 && wire == 2) {
            const uint8_t* bp = nullptr; size_t bl = 0;
            if (!r.read_bytes(bp, bl)) return false;
            node.outputs.emplace_back(reinterpret_cast<const char*>(bp), bl);
        } else if (field == 3 && wire == 2) {
            const uint8_t* bp = nullptr; size_t bl = 0;
            if (!r.read_bytes(bp, bl)) return false;
            node.name.assign(reinterpret_cast<const char*>(bp), bl);
        } else if (field == 4 && wire == 2) {
            const uint8_t* bp = nullptr; size_t bl = 0;
            if (!r.read_bytes(bp, bl)) return false;
            node.op_type.assign(reinterpret_cast<const char*>(bp), bl);
        } else if (field == 5 && wire == 2) { // AttributeProto
            const uint8_t* ap = nullptr; size_t al = 0;
            if (!r.read_bytes(ap, al)) return false;
            PbReader ar{ap, ap + al};
            std::string aname;
            float af = 0.0f;
            int64_t ai = 0;
            std::string as;
            std::vector<int64_t> aints;
            bool got_t = false;
            VisionTensorData at;
            while (!ar.eof()) {
                uint64_t atag = 0;
                if (!ar.read_varint(atag)) return false;
                uint32_t afld = uint32_t(atag >> 3);
                uint32_t awir = uint32_t(atag & 7u);
                if (afld == 1 && awir == 2) {
                    const uint8_t* bp = nullptr; size_t bl = 0;
                    if (!ar.read_bytes(bp, bl)) return false;
                    aname.assign(reinterpret_cast<const char*>(bp), bl);
                } else if (afld == 2 && awir == 5) {
                    uint32_t u = 0; if (!ar.read_u32(u)) return false;
                    std::memcpy(&af, &u, 4);
                } else if (afld == 3 && awir == 0) {
                    uint64_t v = 0; if (!ar.read_varint(v)) return false;
                    ai = static_cast<int64_t>(v);
                } else if (afld == 4 && awir == 2) {
                    const uint8_t* bp = nullptr; size_t bl = 0;
                    if (!ar.read_bytes(bp, bl)) return false;
                    as.assign(reinterpret_cast<const char*>(bp), bl);
                } else if (afld == 5 && awir == 2) {
                    const uint8_t* bp = nullptr; size_t bl = 0;
                    if (!ar.read_bytes(bp, bl)) return false;
                    if (!parse_tensor_proto(bp, bl, at)) return false;
                    got_t = true;
                } else if (afld == 8) {
                    if (awir == 0) {
                        uint64_t v = 0; if (!ar.read_varint(v)) return false;
                        aints.push_back(static_cast<int64_t>(v));
                    } else if (awir == 2) {
                        const uint8_t* bp = nullptr; size_t bl = 0;
                        if (!ar.read_bytes(bp, bl)) return false;
                        PbReader pr{bp, bp + bl};
                        while (!pr.eof()) {
                            uint64_t v = 0; if (!pr.read_varint(v)) return false;
                            aints.push_back(static_cast<int64_t>(v));
                        }
                    } else if (!ar.skip_field(awir)) return false;
                } else {
                    if (!ar.skip_field(awir)) return false;
                }
            }
            if (aname == "kernel_shape") node.kernel_shape = std::move(aints);
            else if (aname == "strides") node.strides = std::move(aints);
            else if (aname == "pads") node.pads = std::move(aints);
            else if (aname == "dilations") node.dilations = std::move(aints);
            else if (aname == "perm") node.perm = std::move(aints);
            else if (aname == "axes") node.axes = std::move(aints);
            else if (aname == "group") node.group = ai;
            else if (aname == "axis") node.axis = ai;
            else if (aname == "keepdims") node.keepdims = ai;
            else if (aname == "ceil_mode") node.ceil_mode = ai;
            else if (aname == "alpha") node.alpha = af;
            else if (aname == "beta") node.beta = af;
            else if (aname == "epsilon") node.epsilon = af;
            else if (aname == "mode") node.mode = std::move(as);
            else if (aname == "coordinate_transformation_mode") node.coord_mode = std::move(as);
            else if (aname == "auto_pad") node.auto_pad = std::move(as);
            else if (aname == "value" && got_t) {
                has_const_tensor = true;
                const_tensor = std::move(at);
            }
        } else {
            if (!r.skip_field(wire)) return false;
        }
    }
    return true;
}

} // namespace

bool VisionOnnxModel::load(const std::string& onnx_path) {
    inputs.clear();
    outputs.clear();
    initializers.clear();
    nodes.clear();

    std::ifstream f(onnx_path, std::ios::binary);
    if (!f) {
        fprintf(stderr, "[vision_onnx] cannot open %s\n", onnx_path.c_str());
        return false;
    }
    std::vector<uint8_t> buf((std::istreambuf_iterator<char>(f)), {});
    PbReader mr{buf.data(), buf.data() + buf.size()};
    const uint8_t* graph_ptr = nullptr;
    size_t graph_len = 0;
    while (!mr.eof()) {
        uint64_t tag = 0;
        if (!mr.read_varint(tag)) return false;
        if ((tag >> 3) == 7 && (tag & 7u) == 2) {
            if (!mr.read_bytes(graph_ptr, graph_len)) return false;
            break;
        }
        if (!mr.skip_field(uint32_t(tag & 7u))) return false;
    }
    if (!graph_ptr) {
        fprintf(stderr, "[vision_onnx] missing GraphProto in %s\n", onnx_path.c_str());
        return false;
    }

    std::vector<VisionNode> raw_nodes;
    PbReader gr{graph_ptr, graph_ptr + graph_len};
    while (!gr.eof()) {
        uint64_t tag = 0;
        if (!gr.read_varint(tag)) return false;
        uint32_t field = uint32_t(tag >> 3);
        uint32_t wire  = uint32_t(tag & 7u);
        if (field == 1 && wire == 2) {
            const uint8_t* np = nullptr; size_t nl = 0;
            if (!gr.read_bytes(np, nl)) return false;
            VisionNode node;
            bool has_ct = false;
            VisionTensorData ct;
            if (!parse_node_proto(np, nl, node, has_ct, ct)) return false;
            // Constant 节点直接提升为只读 initializer
            if (node.op_type == "Constant" && has_ct && !node.outputs.empty()) {
                ct.name = node.outputs[0];
                initializers[ct.name] = std::move(ct);
            } else {
                raw_nodes.push_back(std::move(node));
            }
        } else if (field == 5 && wire == 2) {
            const uint8_t* tp = nullptr; size_t tl = 0;
            if (!gr.read_bytes(tp, tl)) return false;
            VisionTensorData t;
            if (!parse_tensor_proto(tp, tl, t)) return false;
            initializers[t.name] = std::move(t);
        } else if (field == 11 && wire == 2) {
            const uint8_t* ip = nullptr; size_t il = 0;
            if (!gr.read_bytes(ip, il)) return false;
            VisionGraphIO io;
            if (!parse_value_info(ip, il, io)) return false;
            inputs.push_back(std::move(io));
        } else if (field == 12 && wire == 2) {
            const uint8_t* op = nullptr; size_t ol = 0;
            if (!gr.read_bytes(op, ol)) return false;
            VisionGraphIO io;
            if (!parse_value_info(op, ol, io)) return false;
            outputs.push_back(std::move(io));
        } else {
            if (!gr.skip_field(wire)) return false;
        }
    }

    // 过滤掉本身就是 initializer 的 graph.input
    inputs.erase(std::remove_if(inputs.begin(), inputs.end(), [&](const VisionGraphIO& io) {
        return initializers.count(io.name) > 0;
    }), inputs.end());

    // 1. 消除 Identity 节点并重定向下游输入引用
    std::unordered_map<std::string, std::string> alias;
    auto resolve_alias = [&](const std::string& s) {
        std::string cur = s;
        while (alias.count(cur)) cur = alias[cur];
        return cur;
    };
    std::vector<VisionNode> no_id;
    no_id.reserve(raw_nodes.size());
    for (auto& n : raw_nodes) {
        for (auto& in : n.inputs) if (!in.empty()) in = resolve_alias(in);
        if (n.op_type == "Identity" && !n.inputs.empty() && !n.outputs.empty()) {
            alias[n.outputs[0]] = n.inputs[0];
            continue;
        }
        no_id.push_back(std::move(n));
    }
    for (auto& o : outputs) o.name = resolve_alias(o.name);

    // 统计每个张量的消费者列表，便于安全融合
    auto build_consumers = [](const std::vector<VisionNode>& list, const std::vector<VisionGraphIO>& outs) {
        std::unordered_map<std::string, std::vector<size_t>> cons;
        for (size_t i = 0; i < list.size(); ++i) {
            for (const auto& in : list[i].inputs) {
                if (!in.empty()) cons[in].push_back(i);
            }
        }
        for (const auto& o : outs) cons[o.name].push_back(SIZE_MAX); // 图输出不可被吞并
        return cons;
    };

    // 2. 折叠 Conv + BatchNormalization
    auto cons = build_consumers(no_id, outputs);
    std::vector<bool> removed(no_id.size(), false);
    for (size_t i = 0; i < no_id.size(); ++i) {
        if (removed[i] || no_id[i].op_type != "Conv" || no_id[i].outputs.empty()) continue;
        const std::string& conv_out = no_id[i].outputs[0];
        auto it = cons.find(conv_out);
        if (it == cons.end() || it->second.size() != 1 || it->second[0] == SIZE_MAX) continue;
        size_t j = it->second[0];
        if (no_id[j].op_type != "BatchNormalization" || no_id[j].inputs.size() < 5) continue;

        auto wi = initializers.find(no_id[i].inputs[1]);
        auto gi = initializers.find(no_id[j].inputs[1]);
        auto bi = initializers.find(no_id[j].inputs[2]);
        auto mi = initializers.find(no_id[j].inputs[3]);
        auto vi = initializers.find(no_id[j].inputs[4]);
        if (wi == initializers.end() || gi == initializers.end() || bi == initializers.end() ||
            mi == initializers.end() || vi == initializers.end()) continue;

        VisionTensorData w_fused = wi->second;
        int64_t oc = w_fused.dims[0];
        size_t per_oc = w_fused.f32.size() / static_cast<size_t>(oc);
        std::vector<float> b_fused(static_cast<size_t>(oc), 0.0f);
        if (no_id[i].inputs.size() >= 3 && !no_id[i].inputs[2].empty() && initializers.count(no_id[i].inputs[2])) {
            b_fused = initializers[no_id[i].inputs[2]].f32;
        }
        float eps = no_id[j].epsilon;
        for (int64_t c = 0; c < oc; ++c) {
            float sc = gi->second.f32[c] / std::sqrt(vi->second.f32[c] + eps);
            float* wp = w_fused.f32.data() + static_cast<size_t>(c) * per_oc;
            for (size_t k = 0; k < per_oc; ++k) wp[k] *= sc;
            b_fused[c] = (b_fused[c] - mi->second.f32[c]) * sc + bi->second.f32[c];
        }
        std::string new_w_name = no_id[i].inputs[1] + "_bnf_" + std::to_string(i);
        std::string new_b_name = no_id[i].inputs[1] + "_bnb_" + std::to_string(i);
        w_fused.name = new_w_name;
        VisionTensorData b_tensor;
        b_tensor.name = new_b_name;
        b_tensor.dims = {oc};
        b_tensor.f32 = std::move(b_fused);
        initializers[new_w_name] = std::move(w_fused);
        initializers[new_b_name] = std::move(b_tensor);
        no_id[i].inputs[1] = new_w_name;
        if (no_id[i].inputs.size() < 3) no_id[i].inputs.resize(3);
        no_id[i].inputs[2] = new_b_name;
        no_id[i].outputs[0] = no_id[j].outputs[0];
        removed[j] = true;
    }

    std::vector<VisionNode> after_bn;
    for (size_t i = 0; i < no_id.size(); ++i) {
        if (removed[i]) continue;
        // 剩余未折叠的独立 BatchNormalization 展开为预计算 [1, C, 1, 1] 的 Mul + Add
        if (no_id[i].op_type == "BatchNormalization" && no_id[i].inputs.size() >= 5 &&
            initializers.count(no_id[i].inputs[1]) && initializers.count(no_id[i].inputs[2]) &&
            initializers.count(no_id[i].inputs[3]) && initializers.count(no_id[i].inputs[4])) {
            const auto& g = initializers[no_id[i].inputs[1]].f32;
            const auto& b = initializers[no_id[i].inputs[2]].f32;
            const auto& m = initializers[no_id[i].inputs[3]].f32;
            const auto& v = initializers[no_id[i].inputs[4]].f32;
            int64_t C = static_cast<int64_t>(g.size());
            VisionTensorData sc_t, sh_t;
            sc_t.name = no_id[i].outputs[0] + "_bn_sc";
            sh_t.name = no_id[i].outputs[0] + "_bn_sh";
            sc_t.dims = {1, C, 1, 1};
            sh_t.dims = {1, C, 1, 1};
            sc_t.f32.resize(static_cast<size_t>(C));
            sh_t.f32.resize(static_cast<size_t>(C));
            for (int64_t c = 0; c < C; ++c) {
                float sc = g[c] / std::sqrt(v[c] + no_id[i].epsilon);
                sc_t.f32[c] = sc;
                sh_t.f32[c] = b[c] - m[c] * sc;
            }
            initializers[sc_t.name] = sc_t;
            initializers[sh_t.name] = sh_t;
            std::string mid = no_id[i].outputs[0] + "_bn_mul";
            VisionNode mul_n;
            mul_n.op_type = "Mul";
            mul_n.name = no_id[i].name + "_mul";
            mul_n.inputs = {no_id[i].inputs[0], sc_t.name};
            mul_n.outputs = {mid};
            VisionNode add_n;
            add_n.op_type = "Add";
            add_n.name = no_id[i].name + "_add";
            add_n.inputs = {mid, sh_t.name};
            add_n.outputs = {no_id[i].outputs[0]};
            after_bn.push_back(std::move(mul_n));
            after_bn.push_back(std::move(add_n));
            continue;
        }
        after_bn.push_back(std::move(no_id[i]));
    }

    // 3. 融合 Conv + SiLU (Conv -> Sigmoid -> Mul) / Conv + Relu / Conv + Sigmoid
    cons = build_consumers(after_bn, outputs);
    removed.assign(after_bn.size(), false);
    for (size_t i = 0; i < after_bn.size(); ++i) {
        if (removed[i] || after_bn[i].op_type != "Conv" || after_bn[i].outputs.empty()) continue;
        const std::string& y = after_bn[i].outputs[0];
        auto it = cons.find(y);
        if (it == cons.end()) continue;
        const auto& c_list = it->second;

        // Conv -> Relu 或 Conv -> Sigmoid（单消费者）
        if (c_list.size() == 1 && c_list[0] != SIZE_MAX) {
            size_t j = c_list[0];
            if (after_bn[j].op_type == "Relu") {
                after_bn[i].fused_act = VISION_ACT_RELU;
                after_bn[i].outputs[0] = after_bn[j].outputs[0];
                removed[j] = true;
                continue;
            }
            if (after_bn[j].op_type == "Sigmoid") {
                after_bn[i].fused_act = VISION_ACT_SIGMOID;
                after_bn[i].outputs[0] = after_bn[j].outputs[0];
                removed[j] = true;
                continue;
            }
        }
        // Conv -> Sigmoid(y) -> Mul(y, sig)（SiLU 融合）
        if (c_list.size() == 2 && c_list[0] != SIZE_MAX && c_list[1] != SIZE_MAX) {
            size_t sig_idx = SIZE_MAX, mul_idx = SIZE_MAX;
            if (after_bn[c_list[0]].op_type == "Sigmoid" && after_bn[c_list[1]].op_type == "Mul") {
                sig_idx = c_list[0]; mul_idx = c_list[1];
            } else if (after_bn[c_list[1]].op_type == "Sigmoid" && after_bn[c_list[0]].op_type == "Mul") {
                sig_idx = c_list[1]; mul_idx = c_list[0];
            }
            if (sig_idx != SIZE_MAX) {
                const std::string& s = after_bn[sig_idx].outputs[0];
                auto sit = cons.find(s);
                const auto& mi = after_bn[mul_idx].inputs;
                if (sit != cons.end() && sit->second.size() == 1 && sit->second[0] == mul_idx &&
                    mi.size() == 2 && ((mi[0] == y && mi[1] == s) || (mi[0] == s && mi[1] == y))) {
                    after_bn[i].fused_act = VISION_ACT_SILU;
                    after_bn[i].outputs[0] = after_bn[mul_idx].outputs[0];
                    removed[sig_idx] = true;
                    removed[mul_idx] = true;
                }
            }
        }
    }

    for (size_t i = 0; i < after_bn.size(); ++i) {
        if (!removed[i]) nodes.push_back(std::move(after_bn[i]));
    }
    return !nodes.empty() && !inputs.empty() && !outputs.empty();
}
