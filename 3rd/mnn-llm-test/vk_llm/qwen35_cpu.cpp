#include "qwen35_cpu.h"

#include <algorithm>
#include <cmath>
#include <cstring>
#include <thread>

namespace {

inline float silu(float x) {
    return x / (1.0f + std::exp(-x));
}

inline float sigmoid(float x) {
    return 1.0f / (1.0f + std::exp(-x));
}

void rmsnorm_rows(const float* x, const float* w, float* y, int rows, int dim, float eps = 1e-6f) {
    for (int r = 0; r < rows; r++) {
        const float* xr = x + size_t(r) * dim;
        float* yr = y + size_t(r) * dim;
        double ss = 0.0;
        for (int i = 0; i < dim; i++) ss += double(xr[i]) * xr[i];
        float inv = 1.0f / std::sqrt(static_cast<float>(ss / dim) + eps);
        for (int i = 0; i < dim; i++) yr[i] = xr[i] * inv * w[i];
    }
}

} // namespace

bool Qwen35CpuRuntime::init(const Qwen35Model& model, int max_seq, int num_threads) {
    model_ = &model;
    max_seq_ = max_seq;
    num_threads_ = std::max(1, num_threads);
    la_conv_state_.assign(18, std::vector<float>(size_t(Qwen35Model::LA_QKV_DIM) * 3, 0.0f));
    la_rnn_state_.assign(18, std::vector<float>(size_t(Qwen35Model::LA_HEADS) * Qwen35Model::LA_HEAD_DIM * Qwen35Model::LA_HEAD_DIM, 0.0f));
    fa_k_cache_.assign(6, std::vector<float>(size_t(max_seq_) * Qwen35Model::FA_KV_HEADS * Qwen35Model::FA_HEAD_DIM, 0.0f));
    fa_v_cache_.assign(6, std::vector<float>(size_t(max_seq_) * Qwen35Model::FA_KV_HEADS * Qwen35Model::FA_HEAD_DIM, 0.0f));
    return true;
}

void Qwen35CpuRuntime::reset_state() {
    for (auto& v : la_conv_state_) std::fill(v.begin(), v.end(), 0.0f);
    for (auto& v : la_rnn_state_) std::fill(v.begin(), v.end(), 0.0f);
    for (auto& v : fa_k_cache_) std::fill(v.begin(), v.end(), 0.0f);
    for (auto& v : fa_v_cache_) std::fill(v.begin(), v.end(), 0.0f);
}

void Qwen35CpuRuntime::q4_matmul(const Q4Linear& W, const float* X, int L, float* Y, bool add_res) const {
    const int K = W.in_c;
    const int M = W.out_c;
    const int G = K / 64;
    const uint8_t* q4_base = model_->weight_base() + W.q4_off;
    const float* alpha_base = reinterpret_cast<const float*>(model_->weight_base() + W.alpha_off);

    auto worker = [&](int m0, int m1) {
        for (int m = m0; m < m1; m++) {
            const uint8_t* wrow = q4_base + size_t(m) * (K / 2);
            const float* arow = alpha_base + size_t(m) * G * 2;
            for (int l = 0; l < L; l++) {
                const float* xl = X + size_t(l) * K;
                float acc = 0.0f;
                for (int g = 0; g < G; g++) {
                    float offset = arow[g * 2 + 0];
                    float scale = arow[g * 2 + 1];
                    float zero = offset - 8.0f * scale;
                    const uint8_t* gp = wrow + g * 32;
                    const float* xp = xl + g * 64;
                    float sqx = 0.0f, sx = 0.0f;
                    for (int i = 0; i < 32; i++) {
                        uint8_t b = gp[i];
                        float x0 = xp[2 * i + 0];
                        float x1 = xp[2 * i + 1];
                        sqx += float(b >> 4) * x0 + float(b & 0xF) * x1;
                        sx += x0 + x1;
                    }
                    acc += sqx * scale + sx * zero;
                }
                float& dst = Y[size_t(l) * M + m];
                dst = add_res ? (dst + acc) : acc;
            }
        }
    };

    if (num_threads_ <= 1 || M < 64) {
        worker(0, M);
    } else {
        std::vector<std::thread> ts;
        int nt = std::min(num_threads_, M);
        int chunk = (M + nt - 1) / nt;
        for (int t = 0; t < nt; t++) {
            int m0 = t * chunk;
            int m1 = std::min(M, m0 + chunk);
            if (m0 < m1) ts.emplace_back(worker, m0, m1);
        }
        for (auto& th : ts) th.join();
    }
}

int Qwen35CpuRuntime::forward(const std::vector<int>& token_ids, int start_pos, std::vector<float>* out_logits) {
    const int L = static_cast<int>(token_ids.size());
    const int H = Qwen35Model::HIDDEN;
    const int I = Qwen35Model::INTER;

    std::vector<float> x(size_t(L) * H);
    for (int t = 0; t < L; t++) {
        model_->embed_token(token_ids[t], x.data() + size_t(t) * H);
    }

    std::vector<float> norm_x(size_t(L) * H);
    std::vector<float> gate(size_t(L) * I), up(size_t(L) * I);

    int la_idx = 0, fa_idx = 0;
    for (int li = 0; li < Qwen35Model::NUM_LAYERS; li++) {
        const auto& layer = model_->layers[li];
        rmsnorm_rows(x.data(), layer.input_norm.data(), norm_x.data(), L, H);

        if (!layer.is_full_attn) {
            // === Gated DeltaNet (LinearAttention) ===
            const int D = Qwen35Model::LA_QKV_DIM;
            const int NH = Qwen35Model::LA_HEADS;
            const int HD = Qwen35Model::LA_HEAD_DIM;
            std::vector<float> qkv(size_t(L) * D);
            std::vector<float> a(size_t(L) * NH), b(size_t(L) * NH), z(size_t(L) * NH * HD);
            q4_matmul(layer.in_proj_qkv, norm_x.data(), L, qkv.data());
            q4_matmul(layer.in_proj_a, norm_x.data(), L, a.data());
            q4_matmul(layer.in_proj_b, norm_x.data(), L, b.data());
            q4_matmul(layer.in_proj_z, norm_x.data(), L, z.data());

            // 1. Causal depthwise conv1d (kernel=4) + SiLU + update conv_state
            auto& cstate = la_conv_state_[la_idx];
            std::vector<float> conv_out(size_t(L) * D);
            for (int d = 0; d < D; d++) {
                const float* cw = layer.conv1d_w.data() + d * 4;
                float s0 = cstate[d * 3 + 0], s1 = cstate[d * 3 + 1], s2 = cstate[d * 3 + 2];
                for (int t = 0; t < L; t++) {
                    float cur = qkv[size_t(t) * D + d];
                    float sum = s0 * cw[0] + s1 * cw[1] + s2 * cw[2] + cur * cw[3];
                    conv_out[size_t(t) * D + d] = silu(sum);
                    s0 = s1; s1 = s2; s2 = cur;
                }
                cstate[d * 3 + 0] = s0; cstate[d * 3 + 1] = s1; cstate[d * 3 + 2] = s2;
            }

            // 2. Gated Delta Rule recurrence + per-head RMSNorm * silu(z)
            auto& rstate = la_rnn_state_[la_idx];
            std::vector<float> attn_out(size_t(L) * NH * HD);
            const float q_scale = 1.0f / std::sqrt(float(HD));
            for (int t = 0; t < L; t++) {
                const float* co = conv_out.data() + size_t(t) * D;
                for (int h = 0; h < NH; h++) {
                    float q_vec[HD], k_vec[HD], v_vec[HD];
                    double qss = 0.0, kss = 0.0;
                    for (int i = 0; i < HD; i++) {
                        q_vec[i] = co[h * HD + i];
                        k_vec[i] = co[2048 + h * HD + i];
                        v_vec[i] = co[4096 + h * HD + i];
                        qss += double(q_vec[i]) * q_vec[i];
                        kss += double(k_vec[i]) * k_vec[i];
                    }
                    float q_inv = q_scale / std::sqrt(static_cast<float>(qss) + 1e-6f);
                    float k_inv = 1.0f / std::sqrt(static_cast<float>(kss) + 1e-6f);
                    for (int i = 0; i < HD; i++) { q_vec[i] *= q_inv; k_vec[i] *= k_inv; }

                    float av = a[t * NH + h] + layer.dt_bias[h];
                    float sp = (av > 20.0f) ? av : std::log(1.0f + std::exp(av));
                    float g_t = layer.neg_A[h] * sp;
                    float decay = std::exp(g_t);
                    float beta = sigmoid(b[t * NH + h]);

                    float* S = rstate.data() + size_t(h) * HD * HD;
                    float v_pred[HD] = {};
                    for (int dk = 0; dk < HD; dk++) {
                        float* srow = S + dk * HD;
                        float kk = k_vec[dk];
                        for (int dv = 0; dv < HD; dv++) {
                            float sv = srow[dv] * decay;
                            srow[dv] = sv;
                            v_pred[dv] += sv * kk;
                        }
                    }
                    float delta[HD];
                    for (int dv = 0; dv < HD; dv++) delta[dv] = beta * (v_vec[dv] - v_pred[dv]);

                    float o_raw[HD] = {};
                    for (int dk = 0; dk < HD; dk++) {
                        float* srow = S + dk * HD;
                        float kk = k_vec[dk], qq = q_vec[dk];
                        for (int dv = 0; dv < HD; dv++) {
                            float sv = srow[dv] + kk * delta[dv];
                            srow[dv] = sv;
                            o_raw[dv] += sv * qq;
                        }
                    }

                    // Per-head RMSNorm(128) * silu(z)
                    double oss = 0.0;
                    for (int dv = 0; dv < HD; dv++) oss += double(o_raw[dv]) * o_raw[dv];
                    float o_inv = 1.0f / std::sqrt(static_cast<float>(oss / HD) + 1e-6f);
                    float* dst = attn_out.data() + (size_t(t) * NH + h) * HD;
                    const float* zv = z.data() + (size_t(t) * NH + h) * HD;
                    for (int dv = 0; dv < HD; dv++) {
                        dst[dv] = (o_raw[dv] * o_inv * layer.la_norm[dv]) * silu(zv[dv]);
                    }
                }
            }
            q4_matmul(layer.out_proj, attn_out.data(), L, x.data(), true);
            la_idx++;
        } else {
            // === Full GQA Attention (8 Q heads, 2 KV heads, head_dim=256, partial RoPE 64) ===
            const int NQ = Qwen35Model::FA_Q_HEADS;
            const int NKV = Qwen35Model::FA_KV_HEADS;
            const int HD = Qwen35Model::FA_HEAD_DIM;
            const int RD = Qwen35Model::FA_ROPE_DIM;
            std::vector<float> qg(size_t(L) * NQ * HD * 2);
            std::vector<float> k(size_t(L) * NKV * HD), v(size_t(L) * NKV * HD);
            q4_matmul(layer.q_proj, norm_x.data(), L, qg.data());
            q4_matmul(layer.k_proj, norm_x.data(), L, k.data());
            q4_matmul(layer.v_proj, norm_x.data(), L, v.data());

            std::vector<float> q(size_t(L) * NQ * HD), q_gate(size_t(L) * NQ * HD);
            for (int t = 0; t < L; t++) {
                for (int h = 0; h < NQ; h++) {
                    const float* src = qg.data() + (size_t(t) * NQ + h) * (HD * 2);
                    memcpy(q.data() + (size_t(t) * NQ + h) * HD, src, HD * sizeof(float));
                    memcpy(q_gate.data() + (size_t(t) * NQ + h) * HD, src + HD, HD * sizeof(float));
                }
            }
            rmsnorm_rows(q.data(), layer.q_norm.data(), q.data(), L * NQ, HD);
            rmsnorm_rows(k.data(), layer.k_norm.data(), k.data(), L * NKV, HD);

            // Partial RoPE (first 64 dims) + write KV cache
            auto& kc = fa_k_cache_[fa_idx];
            auto& vc = fa_v_cache_[fa_idx];
            for (int t = 0; t < L; t++) {
                int pos = start_pos + t;
                float cs[RD / 2], sn[RD / 2];
                for (int i = 0; i < RD / 2; i++) {
                    float ang = float(pos) * model_->rope_inv_freq[i];
                    cs[i] = std::cos(ang);
                    sn[i] = std::sin(ang);
                }
                for (int h = 0; h < NQ; h++) {
                    float* qh = q.data() + (size_t(t) * NQ + h) * HD;
                    for (int i = 0; i < RD / 2; i++) {
                        float x0 = qh[i], x1 = qh[i + RD / 2];
                        qh[i] = x0 * cs[i] - x1 * sn[i];
                        qh[i + RD / 2] = x1 * cs[i] + x0 * sn[i];
                    }
                }
                for (int h = 0; h < NKV; h++) {
                    float* kh = k.data() + (size_t(t) * NKV + h) * HD;
                    for (int i = 0; i < RD / 2; i++) {
                        float x0 = kh[i], x1 = kh[i + RD / 2];
                        kh[i] = x0 * cs[i] - x1 * sn[i];
                        kh[i + RD / 2] = x1 * cs[i] + x0 * sn[i];
                    }
                    memcpy(kc.data() + (size_t(pos) * NKV + h) * HD, kh, HD * sizeof(float));
                    memcpy(vc.data() + (size_t(pos) * NKV + h) * HD, v.data() + (size_t(t) * NKV + h) * HD, HD * sizeof(float));
                }
            }

            // GQA scaled dot-product attention + output gate sigmoid
            std::vector<float> attn_out(size_t(L) * NQ * HD, 0.0f);
            const float scale = 1.0f / std::sqrt(float(HD));
            for (int t = 0; t < L; t++) {
                int total_k = start_pos + t + 1;
                std::vector<float> scores(total_k);
                for (int h = 0; h < NQ; h++) {
                    int kvh = h / (NQ / NKV);
                    const float* qh = q.data() + (size_t(t) * NQ + h) * HD;
                    float max_s = -1e30f;
                    for (int s = 0; s < total_k; s++) {
                        const float* kh = kc.data() + (size_t(s) * NKV + kvh) * HD;
                        float dot = 0.0f;
                        for (int d = 0; d < HD; d++) dot += qh[d] * kh[d];
                        scores[s] = dot * scale;
                        if (scores[s] > max_s) max_s = scores[s];
                    }
                    float sum_e = 0.0f;
                    for (int s = 0; s < total_k; s++) { scores[s] = std::exp(scores[s] - max_s); sum_e += scores[s]; }
                    float inv_e = 1.0f / sum_e;
                    float* dst = attn_out.data() + (size_t(t) * NQ + h) * HD;
                    const float* gh = q_gate.data() + (size_t(t) * NQ + h) * HD;
                    for (int s = 0; s < total_k; s++) {
                        float w = scores[s] * inv_e;
                        const float* vh = vc.data() + (size_t(s) * NKV + kvh) * HD;
                        for (int d = 0; d < HD; d++) dst[d] += w * vh[d];
                    }
                    for (int d = 0; d < HD; d++) dst[d] *= sigmoid(gh[d]);
                }
            }
            q4_matmul(layer.o_proj, attn_out.data(), L, x.data(), true);
            fa_idx++;
        }

        // === SwiGLU MLP ===
        rmsnorm_rows(x.data(), layer.post_attn_norm.data(), norm_x.data(), L, H);
        q4_matmul(layer.gate_proj, norm_x.data(), L, gate.data());
        q4_matmul(layer.up_proj, norm_x.data(), L, up.data());
        for (size_t i = 0; i < gate.size(); i++) gate[i] = silu(gate[i]) * up[i];
        q4_matmul(layer.down_proj, gate.data(), L, x.data(), true);
    }

    // Final RMSNorm + lm_head on last token ONLY
    std::vector<float> last_norm(H);
    rmsnorm_rows(x.data() + size_t(L - 1) * H, model_->final_norm.data(), last_norm.data(), 1, H);
    std::vector<float> logits(Qwen35Model::VOCAB);
    q4_matmul(model_->lm_head, last_norm.data(), 1, logits.data());

    int best_id = 0;
    float best_val = logits[0];
    for (int i = 1; i < Qwen35Model::VOCAB; i++) {
        if (logits[i] > best_val) { best_val = logits[i]; best_id = i; }
    }
    if (out_logits) *out_logits = std::move(logits);
    return best_id;
}
