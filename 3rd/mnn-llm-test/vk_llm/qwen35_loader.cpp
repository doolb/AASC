#include "qwen35_loader.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fcntl.h>
#include <fstream>
#include <memory>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>

namespace {

// Minimal fast JSON DOM sufficient for llm.mnn.json (~5 MB, parses in ~40 ms)
struct JVal {
    enum Type { J_NULL, J_BOOL, J_NUM, J_STR, J_ARR, J_OBJ } type = J_NULL;
    bool b = false;
    double num = 0.0;
    std::string str;
    std::vector<JVal> arr;
    std::unordered_map<std::string, JVal> obj;

    const JVal* get(const char* k) const {
        if (type != J_OBJ) return nullptr;
        auto it = obj.find(k);
        return it == obj.end() ? nullptr : &it->second;
    }
    int as_int(int def = 0) const { return type == J_NUM ? static_cast<int>(num) : def; }
    int64_t as_i64(int64_t def = 0) const { return type == J_NUM ? static_cast<int64_t>(num) : def; }
    bool as_bool(bool def = false) const { return type == J_BOOL ? b : def; }
    const std::string& as_str() const { static const std::string empty; return type == J_STR ? str : empty; }
};

class JParser {
public:
    JParser(const char* s, size_t n) : s_(s), n_(n) {}
    bool parse(JVal& out) {
        skip_ws();
        return parse_val(out);
    }
private:
    const char* s_;
    size_t n_;
    size_t p_ = 0;

    void skip_ws() {
        while (p_ < n_ && (s_[p_] == ' ' || s_[p_] == '\t' || s_[p_] == '\n' || s_[p_] == '\r')) p_++;
    }
    bool parse_str(std::string& out) {
        if (p_ >= n_ || s_[p_] != '"') return false;
        p_++;
        out.clear();
        while (p_ < n_) {
            char c = s_[p_++];
            if (c == '"') return true;
            if (c == '\\' && p_ < n_) {
                char e = s_[p_++];
                if (e == '"' || e == '\\' || e == '/') out.push_back(e);
                else if (e == 'n') out.push_back('\n');
                else if (e == 'r') out.push_back('\r');
                else if (e == 't') out.push_back('\t');
                else if (e == 'u' && p_ + 4 <= n_) { p_ += 4; out.push_back('?'); }
                else out.push_back(e);
            } else {
                out.push_back(c);
            }
        }
        return false;
    }
    bool parse_val(JVal& v) {
        skip_ws();
        if (p_ >= n_) return false;
        char c = s_[p_];
        if (c == '"') {
            v.type = JVal::J_STR;
            return parse_str(v.str);
        }
        if (c == '{') {
            p_++;
            v.type = JVal::J_OBJ;
            skip_ws();
            if (p_ < n_ && s_[p_] == '}') { p_++; return true; }
            while (p_ < n_) {
                skip_ws();
                std::string k;
                if (!parse_str(k)) return false;
                skip_ws();
                if (p_ >= n_ || s_[p_] != ':') return false;
                p_++;
                JVal val;
                if (!parse_val(val)) return false;
                v.obj.emplace(std::move(k), std::move(val));
                skip_ws();
                if (p_ < n_ && s_[p_] == ',') { p_++; continue; }
                if (p_ < n_ && s_[p_] == '}') { p_++; return true; }
                return false;
            }
            return false;
        }
        if (c == '[') {
            p_++;
            v.type = JVal::J_ARR;
            skip_ws();
            if (p_ < n_ && s_[p_] == ']') { p_++; return true; }
            while (p_ < n_) {
                JVal elem;
                if (!parse_val(elem)) return false;
                v.arr.push_back(std::move(elem));
                skip_ws();
                if (p_ < n_ && s_[p_] == ',') { p_++; continue; }
                if (p_ < n_ && s_[p_] == ']') { p_++; return true; }
                return false;
            }
            return false;
        }
        if (c == 't' && p_ + 4 <= n_ && memcmp(s_ + p_, "true", 4) == 0) {
            p_ += 4; v.type = JVal::J_BOOL; v.b = true; return true;
        }
        if (c == 'f' && p_ + 5 <= n_ && memcmp(s_ + p_, "false", 5) == 0) {
            p_ += 5; v.type = JVal::J_BOOL; v.b = false; return true;
        }
        if (c == 'n' && p_ + 4 <= n_ && memcmp(s_ + p_, "null", 4) == 0) {
            p_ += 4; v.type = JVal::J_NULL; return true;
        }
        if (c == '-' || (c >= '0' && c <= '9')) {
            char* endp = nullptr;
            v.num = strtod(s_ + p_, &endp);
            if (endp == s_ + p_) return false;
            p_ = static_cast<size_t>(endp - s_);
            v.type = JVal::J_NUM;
            return true;
        }
        return false;
    }
};

std::string b64_decode(const std::string& in) {
    static const int8_t T[256] = {
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,62,-1,-1,-1,63,52,53,54,55,56,57,58,59,60,61,-1,-1,-1,-1,-1,-1,
        -1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,-1,-1,-1,-1,-1,
        -1,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45,46,47,48,49,50,51,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
    };
    std::string out;
    out.reserve(in.size() * 3 / 4);
    int val = 0, valb = -8;
    for (unsigned char c : in) {
        int d = T[c];
        if (d == -1) break;
        val = (val << 6) + d;
        valb += 6;
        if (valb >= 0) {
            out.push_back(static_cast<char>((val >> valb) & 0xFF));
            valb -= 8;
        }
    }
    return out;
}

bool parse_q4_conv(const JVal& op, const uint8_t* mapped, size_t mapped_sz, Q4Linear& out) {
    const JVal* m = op.get("main");
    if (!m) return false;
    const JVal* common = m->get("common");
    const JVal* qp = m->get("quanParameter");
    const JVal* ext = m->get("external");
    if (!common || !qp || !ext || ext->arr.size() < 3) return false;

    out.in_c = common->get("inputCount")->as_int();
    out.out_c = common->get("outputCount")->as_int();
    if (out.in_c <= 0 || out.out_c <= 0 || (out.in_c % 64) != 0) return false;
    bool shape32 = qp->get("shapeInt32") && qp->get("shapeInt32")->as_bool();
    uint64_t hdr = shape32 ? 26 : 22;
    uint64_t base_off = static_cast<uint64_t>(ext->arr[0].as_i64());
    uint64_t w_total = static_cast<uint64_t>(ext->arr[1].as_i64());
    uint64_t a_bytes = static_cast<uint64_t>(ext->arr[2].as_i64());
    if (w_total < hdr || base_off + w_total + a_bytes > mapped_sz) return false;

    out.q4_off = base_off + hdr;
    out.q4_bytes = w_total - hdr;
    out.alpha_off = base_off + w_total;
    out.alpha_bytes = a_bytes;

    const uint64_t groups = uint64_t(out.out_c) * (out.in_c / 64);
    const JVal* storage = qp->get("scaleStorage");
    const bool explicit_fp16 = storage && storage->as_str() == "FP16";
    const bool explicit_fp32 = storage && storage->as_str() == "FP32";
    if (explicit_fp16 || (!explicit_fp32 && out.alpha_bytes == groups * 4)) {
        out.alpha_fp16 = true;
    } else {
        out.alpha_fp16 = false;
    }

    const uint64_t expected_alpha = groups * (out.alpha_fp16 ? 4 : 8);
    if (out.q4_bytes != uint64_t(out.out_c) * out.in_c / 2 || out.alpha_bytes != expected_alpha) {
        return false;
    }
    out.q4_data = mapped + out.q4_off;
    out.alpha_data = mapped + out.alpha_off;
    return true;
}

bool read_json_f32_array(const JVal* arr, std::vector<float>& out, int expected_dim) {
    if (!arr || arr->type != JVal::J_ARR || static_cast<int>(arr->arr.size()) != expected_dim) return false;
    out.resize(expected_dim);
    for (int i = 0; i < expected_dim; i++) out[i] = static_cast<float>(arr->arr[i].num);
    return true;
}

bool read_norm_gamma(const JVal& op, const uint8_t* mapped, size_t mapped_sz, std::vector<float>& out, int expected_dim) {
    const JVal* m = op.get("main");
    if (!m) return false;
    const JVal* ext = m->get("external");
    if (!ext || ext->arr.size() < 2) return false;
    uint64_t off = static_cast<uint64_t>(ext->arr[0].as_i64());
    uint64_t bytes = static_cast<uint64_t>(ext->arr[1].as_i64());
    if (bytes != uint64_t(expected_dim) * 4 || off + bytes > mapped_sz) return false;
    out.resize(expected_dim);
    memcpy(out.data(), mapped + off, bytes);
    return true;
}

bool read_inline_f32(const JVal& op, std::vector<float>& out, size_t expected) {
    const JVal* m = op.get("main");
    if (!m) return false;
    const JVal* f = m->get("float32s");
    if (!f || f->arr.size() != expected) return false;
    out.resize(expected);
    for (size_t i = 0; i < expected; i++) out[i] = static_cast<float>(f->arr[i].num);
    return true;
}

} // namespace

Qwen35Model::~Qwen35Model() { close(); }

void Qwen35Model::close() {
    fused_qg_storage_.clear();
    fused_qg_storage_.shrink_to_fit();
    if (mapped_ && mapped_ != MAP_FAILED) {
        munmap(mapped_, mapped_size_);
    }
    mapped_ = nullptr;
    mapped_size_ = 0;
    if (fd_ >= 0) {
        ::close(fd_);
        fd_ = -1;
    }
}

bool Qwen35Model::load(const std::string& model_dir) {
    close();
    std::string weight_path = model_dir + "/llm.mnn.weight";
    std::string json_path = model_dir + "/llm.mnn.json";

    fd_ = ::open(weight_path.c_str(), O_RDONLY);
    if (fd_ < 0) { fprintf(stderr, "Cannot open %s\n", weight_path.c_str()); return false; }
    struct stat st{};
    if (fstat(fd_, &st) != 0) { close(); return false; }
    mapped_size_ = static_cast<size_t>(st.st_size);
    mapped_ = static_cast<uint8_t*>(mmap(nullptr, mapped_size_, PROT_READ, MAP_PRIVATE, fd_, 0));
    if (mapped_ == MAP_FAILED) { mapped_ = nullptr; close(); return false; }

    // Read llm.mnn.json
    std::ifstream jf(json_path, std::ios::binary);
    if (!jf) { fprintf(stderr, "Cannot open %s\n", json_path.c_str()); close(); return false; }
    std::string jstr((std::istreambuf_iterator<char>(jf)), {});

    JVal root;
    JParser parser(jstr.data(), jstr.size());
    if (!parser.parse(root)) { fprintf(stderr, "Failed to parse %s\n", json_path.c_str()); close(); return false; }

    const JVal* oplists = root.get("oplists");
    if (!oplists || oplists->type != JVal::J_ARR) { close(); return false; }

    // Map output tensor index -> op pointer for tracing inline constants
    std::unordered_map<int, const JVal*> out2op;
    for (const auto& op : oplists->arr) {
        const JVal* outs = op.get("outputIndexes");
        if (outs) {
            for (const auto& oi : outs->arr) out2op[oi.as_int()] = &op;
        }
    }

    layers.clear();
    layers.resize(NUM_LAYERS);
    for (int i = 0; i < NUM_LAYERS; i++) {
        layers[i].index = i;
        layers[i].is_full_attn = ((i % 4) == 3);
    }

    // RoPE inv_freq: theta = 10,000,000, rotary_dim = 64
    for (int i = 0; i < FA_ROPE_DIM / 2; i++) {
        rope_inv_freq[i] = static_cast<float>(1.0 / std::pow(10000000.0, double(2 * i) / double(FA_ROPE_DIM)));
    }

    struct ConvBinding {
        const char* token;
        Q4Linear Qwen35Layer::*field;
    };
    static const ConvBinding kConvBindings[] = {
        {"/self_attn/in_proj_qkv/", &Qwen35Layer::in_proj_qkv},
        {"/self_attn/in_proj_a/",   &Qwen35Layer::in_proj_a},
        {"/self_attn/in_proj_b/",   &Qwen35Layer::in_proj_b},
        {"/self_attn/in_proj_z/",   &Qwen35Layer::in_proj_z},
        {"/self_attn/out_proj/",    &Qwen35Layer::out_proj},
        {"/self_attn/q_proj/",      &Qwen35Layer::q_proj},
        {"/self_attn/q_gate_proj/", &Qwen35Layer::q_gate_proj},
        {"/self_attn/k_proj/",      &Qwen35Layer::k_proj},
        {"/self_attn/v_proj/",      &Qwen35Layer::v_proj},
        {"/self_attn/o_proj/",      &Qwen35Layer::o_proj},
        {"/mlp/gate_proj/",         &Qwen35Layer::gate_proj},
        {"/mlp/up_proj/",           &Qwen35Layer::up_proj},
        {"/mlp/down_proj/",         &Qwen35Layer::down_proj},
    };

    int parsed_convs = 0;
    for (const auto& op : oplists->arr) {
        const std::string& type = op.get("type") ? op.get("type")->as_str() : "";
        const std::string& name = op.get("name") ? op.get("name")->as_str() : "";

        if (type == "Convolution") {
            if (name == "/lm/lm_head/Linear") {
                if (!parse_q4_conv(op, mapped_, mapped_size_, lm_head)) { fprintf(stderr, "Bad lm_head\n"); return false; }
                parsed_convs++;
                continue;
            }
            int l = -1;
            if (sscanf(name.c_str(), "/layers.%d/", &l) == 1 && l >= 0 && l < NUM_LAYERS) {
                auto& L = layers[l];
                for (const auto& binding : kConvBindings) {
                    if (name.find(binding.token) != std::string::npos) {
                        if (!parse_q4_conv(op, mapped_, mapped_size_, L.*(binding.field))) {
                            fprintf(stderr, "Bad conv %s\n", name.c_str());
                            return false;
                        }
                        parsed_convs++;
                        break;
                    }
                }
            }
        } else if (type == "LayerNorm") {
            if (name == "hidden_states") {
                if (!read_norm_gamma(op, mapped_, mapped_size_, final_norm, HIDDEN)) return false;
                continue;
            }
            int l = -1;
            if (sscanf(name.c_str(), "/blocks.%d/", &l) == 1 && l >= 0 && l < NUM_LAYERS) {
                auto& L = layers[l];
                if (name.find("/input_layernorm/") != std::string::npos) {
                    if (!read_norm_gamma(op, mapped_, mapped_size_, L.input_norm, HIDDEN)) return false;
                } else if (name.find("/post_attention_layernorm/") != std::string::npos) {
                    if (!read_norm_gamma(op, mapped_, mapped_size_, L.post_attn_norm, HIDDEN)) return false;
                } else if (name.find("/self_attn/norm/") != std::string::npos) {
                    if (!read_norm_gamma(op, mapped_, mapped_size_, L.la_norm, LA_HEAD_DIM)) return false;
                } else if (name.find("/self_attn/q_norm/") != std::string::npos) {
                    if (!read_norm_gamma(op, mapped_, mapped_size_, L.q_norm, FA_HEAD_DIM)) return false;
                } else if (name.find("/self_attn/k_norm/") != std::string::npos) {
                    if (!read_norm_gamma(op, mapped_, mapped_size_, L.k_norm, FA_HEAD_DIM)) return false;
                }
            }
        } else if (type == "RoPE") {
            // MNN 3.6.1 将 Full Attention 的 q_norm / k_norm 内联在 FusedRoPE 节点的 main 字段中
            int l = -1;
            if (sscanf(name.c_str(), "/layers.%d/", &l) == 1 && l >= 0 && l < NUM_LAYERS) {
                auto& L = layers[l];
                const JVal* m = op.get("main");
                if (m) {
                    const JVal* qn = m->get("q_norm");
                    if (qn && L.q_norm.empty()) {
                        if (!read_json_f32_array(qn->get("gamma"), L.q_norm, FA_HEAD_DIM)) return false;
                    }
                    const JVal* kn = m->get("k_norm");
                    if (kn && L.k_norm.empty()) {
                        if (!read_json_f32_array(kn->get("gamma"), L.k_norm, FA_HEAD_DIM)) return false;
                    }
                }
            }
        } else if (type == "LinearAttention") {
            int l = -1;
            if (sscanf(name.c_str(), "/layers.%d/", &l) == 1 && l >= 0 && l < NUM_LAYERS) {
                auto& L = layers[l];
                const JVal* ins = op.get("inputIndexes");
                if (!ins || ins->arr.size() < 4) return false;
                const JVal* cw_op = out2op[ins->arr[3].as_int()];
                const JVal* g_op = out2op[ins->arr[1].as_int()];
                if (!cw_op || !g_op) return false;
                if (!read_inline_f32(*cw_op, L.conv1d_w, LA_QKV_DIM * LA_CONV_K)) return false;
                const JVal* g_ins = g_op->get("inputIndexes");
                const JVal* negA_op = out2op[g_ins->arr[0].as_int()];
                const JVal* sp_op = out2op[g_ins->arr[1].as_int()];
                const JVal* add1_op = out2op[sp_op->get("inputIndexes")->arr[0].as_int()];
                const JVal* exp_op = out2op[add1_op->get("inputIndexes")->arr[0].as_int()];
                const JVal* addb_op = out2op[exp_op->get("inputIndexes")->arr[0].as_int()];
                const JVal* bias_op = out2op[addb_op->get("inputIndexes")->arr[1].as_int()];
                if (!read_inline_f32(*negA_op, L.neg_A, LA_HEADS)) return false;
                if (!read_inline_f32(*bias_op, L.dt_bias, LA_HEADS)) return false;
            }
        }
    }

    // 若为 MNN 3.6.1 拆分图（q_proj 2048 + q_gate_proj 2048），按 8 heads x [256 Q, 256 Gate] 无损交错合并为 4096 行
    size_t fused_total_bytes = 0;
    int split_qg_layers = 0;
    for (const auto& L : layers) {
        if (!L.is_full_attn) continue;
        if (L.q_gate_proj.out_c > 0) {
            if (L.q_proj.in_c != HIDDEN || L.q_proj.out_c != FA_Q_HEADS * FA_HEAD_DIM ||
                L.q_gate_proj.in_c != HIDDEN || L.q_gate_proj.out_c != FA_Q_HEADS * FA_HEAD_DIM ||
                L.q_proj.alpha_fp16 != L.q_gate_proj.alpha_fp16) {
                fprintf(stderr, "Invalid split q_proj/q_gate_proj in layer %d\n", L.index);
                return false;
            }
            fused_total_bytes += size_t(L.q_proj.q4_bytes + L.q_gate_proj.q4_bytes);
            fused_total_bytes += size_t(L.q_proj.alpha_bytes + L.q_gate_proj.alpha_bytes);
            split_qg_layers++;
        }
    }
    if (split_qg_layers > 0) {
        if (split_qg_layers != 6) {
            fprintf(stderr, "Inconsistent split q_gate_proj layers: %d (expect 6)\n", split_qg_layers);
            return false;
        }
        // 一次性分配，确保各层写入的指针在模型生命周期内保持稳定
        fused_qg_storage_.resize(fused_total_bytes);
        size_t cursor = 0;
        const size_t q4_row_bytes = size_t(HIDDEN) / 2;
        const size_t head_q4_bytes = size_t(FA_HEAD_DIM) * q4_row_bytes;
        for (auto& L : layers) {
            if (!L.is_full_attn) continue;
            const size_t alpha_row_bytes = size_t(HIDDEN / GROUP_SIZE) * (L.q_proj.alpha_fp16 ? 4 : 8);
            const size_t head_alpha_bytes = size_t(FA_HEAD_DIM) * alpha_row_bytes;

            const uint8_t* q_w = L.q_proj.q4_ptr(mapped_);
            const uint8_t* g_w = L.q_gate_proj.q4_ptr(mapped_);
            const uint8_t* q_a = L.q_proj.alpha_data ? L.q_proj.alpha_data : (mapped_ + L.q_proj.alpha_off);
            const uint8_t* g_a = L.q_gate_proj.alpha_data ? L.q_gate_proj.alpha_data : (mapped_ + L.q_gate_proj.alpha_off);

            uint8_t* dst_w = fused_qg_storage_.data() + cursor;
            const size_t total_w = size_t(L.q_proj.q4_bytes + L.q_gate_proj.q4_bytes);
            cursor += total_w;
            uint8_t* dst_a = fused_qg_storage_.data() + cursor;
            const size_t total_a = size_t(L.q_proj.alpha_bytes + L.q_gate_proj.alpha_bytes);
            cursor += total_a;

            for (int h = 0; h < FA_Q_HEADS; h++) {
                memcpy(dst_w + size_t(h * 2 + 0) * head_q4_bytes, q_w + size_t(h) * head_q4_bytes, head_q4_bytes);
                memcpy(dst_w + size_t(h * 2 + 1) * head_q4_bytes, g_w + size_t(h) * head_q4_bytes, head_q4_bytes);
                memcpy(dst_a + size_t(h * 2 + 0) * head_alpha_bytes, q_a + size_t(h) * head_alpha_bytes, head_alpha_bytes);
                memcpy(dst_a + size_t(h * 2 + 1) * head_alpha_bytes, g_a + size_t(h) * head_alpha_bytes, head_alpha_bytes);
            }

            L.q_proj.out_c = FA_Q_HEADS * FA_HEAD_DIM * 2;
            L.q_proj.q4_off = 0;
            L.q_proj.q4_bytes = total_w;
            L.q_proj.q4_data = dst_w;
            L.q_proj.alpha_off = 0;
            L.q_proj.alpha_bytes = total_a;
            L.q_proj.alpha_data = dst_a;
        }
    }

    const int expect_convs = (split_qg_layers == 6) ? 193 : 187;
    if (parsed_convs != expect_convs || final_norm.size() != HIDDEN || lm_head.out_c != VOCAB) {
        fprintf(stderr, "Incomplete Qwen3.5 parse: convs=%d (expect %d)\n", parsed_convs, expect_convs);
        return false;
    }
    for (const auto& L : layers) {
        if (!L.is_full_attn) continue;
        if (L.q_proj.out_c != FA_Q_HEADS * FA_HEAD_DIM * 2 ||
            L.q_norm.size() != FA_HEAD_DIM || L.k_norm.size() != FA_HEAD_DIM) {
            fprintf(stderr, "Incomplete Full Attention layer %d: q_out=%d q_norm=%zu k_norm=%zu\n",
                    L.index, L.q_proj.out_c, L.q_norm.size(), L.k_norm.size());
            return false;
        }
    }
    return true;
}

void Qwen35Model::embed_token(int token_id, float* out_1024) const {
    if (token_id < 0 || token_id >= lm_head.out_c) token_id = 0;
    const uint8_t* q4 = lm_head.q4_ptr(mapped_) + size_t(token_id) * (HIDDEN / 2);
    const size_t group_base = size_t(token_id) * (HIDDEN / GROUP_SIZE);
    for (int g = 0; g < HIDDEN / GROUP_SIZE; g++) {
        float offset = 0.0f, scale = 0.0f;
        lm_head.read_alpha(mapped_, group_base + g, offset, scale);
        float zero = offset - 8.0f * scale;
        const uint8_t* gp = q4 + g * (GROUP_SIZE / 2);
        float* dst = out_1024 + g * GROUP_SIZE;
        for (int i = 0; i < GROUP_SIZE / 2; i++) {
            uint8_t b = gp[i];
            dst[2 * i + 0] = float(b >> 4) * scale + zero;
            dst[2 * i + 1] = float(b & 0xF) * scale + zero;
        }
    }
}

bool Qwen35Tokenizer::load(const std::string& path) {
    std::ifstream f(path);
    if (!f) return false;
    std::string l0, l1, l2, l3;
    if (!std::getline(f, l0) || !std::getline(f, l1) || !std::getline(f, l2) || !std::getline(f, l3)) return false;
    int vocab_n = atoi(l3.c_str());
    if (vocab_n <= 0) return false;

    id_to_str_.clear();
    id_to_str_.reserve(vocab_n);
    str_to_id_.clear();
    special_to_id_.clear();
    max_tok_len_ = 0;

    std::string line;
    for (int id = 0; id < vocab_n && std::getline(f, line); id++) {
        if (!line.empty() && line.back() == '\r') line.pop_back();
        std::string s = b64_decode(line);
        if (s.size() > max_tok_len_) max_tok_len_ = s.size();
        id_to_str_.push_back(s);
        if (!s.empty() && str_to_id_.find(s) == str_to_id_.end()) {
            str_to_id_[s] = id;
        }
        if (id >= 248044) {
            special_to_id_[s] = id;
            if (s == "<|im_start|>") im_start_id = id;
            else if (s == "<|im_end|>") im_end_id = id;
            else if (s == "<|endoftext|>") endo_id = id;
            else if (s == "<think>") think_start_id = id;
            else if (s == "</think>") think_end_id = id;
        }
    }
    return !id_to_str_.empty();
}

std::vector<int> Qwen35Tokenizer::encode(const std::string& text) const {
    std::vector<int> ids;
    size_t i = 0;
    while (i < text.size()) {
        // Check special tokens first (exact match)
        int matched = -1;
        size_t mlen = 0;
        if (text[i] == '<') {
            for (const auto& kv : special_to_id_) {
                if (kv.first.size() <= text.size() - i &&
                    memcmp(text.data() + i, kv.first.data(), kv.first.size()) == 0 &&
                    kv.first.size() > mlen) {
                    matched = kv.second;
                    mlen = kv.first.size();
                }
            }
        }
        if (matched >= 0) {
            ids.push_back(matched);
            i += mlen;
            continue;
        }
        // Longest vocabulary prefix match (clean greedy tokenization for prompt testing)
        size_t limit = std::min(max_tok_len_, text.size() - i);
        for (size_t len = limit; len >= 1; len--) {
            auto it = str_to_id_.find(text.substr(i, len));
            if (it != str_to_id_.end() && it->second < 248044) {
                matched = it->second;
                mlen = len;
                break;
            }
        }
        if (matched >= 0) {
            ids.push_back(matched);
            i += mlen;
        } else {
            i++; // skip unknown byte
        }
    }
    return ids;
}

std::string Qwen35Tokenizer::decode_token(int id) const {
    if (id < 0 || static_cast<size_t>(id) >= id_to_str_.size()) return "";
    return id_to_str_[static_cast<size_t>(id)];
}

std::string Qwen35Tokenizer::decode(const std::vector<int>& ids) const {
    std::string out;
    for (int id : ids) out += decode_token(id);
    return out;
}
