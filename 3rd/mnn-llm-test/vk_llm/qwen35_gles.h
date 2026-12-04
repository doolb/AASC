#pragma once
#include "qwen35_loader.h"

#include <string>
#include <vector>

#if defined(__ANDROID__) || defined(ENABLE_GLES)
#include <EGL/egl.h>
#include <GLES3/gl3.h>
#endif

// Custom OpenGL ES 3.0/3.2 MRT4 (FP16) Qwen3.5-0.8B Inference Runtime.
// - Folded 4-layer TEXTURE_2D_ARRAY (GL_RGBA16F) activations, dedicated pre-bound MRT4 FBO per render target.
// - INT4 Group-64 weights in GL_RGBA8UI (usampler2D) + FP16 (zero_adj, scale) in GL_RG16F.
// - Every single one of the 187 Linear layers (M % 16 == 0) executes in ONE MRT4 draw call (16 channels/fragment).
// - Full GPU-resident DeltaNet (18 layers) + Full GQA (6 layers) + SwiGLU + lm_head + GPU Argmax.
class Qwen35GlesRuntime {
public:
    Qwen35GlesRuntime() = default;
    ~Qwen35GlesRuntime();
    Qwen35GlesRuntime(const Qwen35GlesRuntime&) = delete;
    Qwen35GlesRuntime& operator=(const Qwen35GlesRuntime&) = delete;

    bool init(const Qwen35Model& model, int max_seq = 512, int max_prefill = 128);
    void destroy();
    void reset_state();

    // Forward token_ids[0..L-1] starting at start_pos. Returns argmax next token ID.
    int forward(const std::vector<int>& token_ids, int start_pos, std::vector<float>* out_logits = nullptr);

    const char* device_name() const { return renderer_.c_str(); }
    const char* kernel_name() const { return "gles-mrt4-fp16"; }

private:
#if defined(__ANDROID__) || defined(ENABLE_GLES)
    struct TexFbo {
        GLuint tex = 0;
        GLuint fbo = 0; // dedicated pre-bound MRT4 FBO (4 layers of TEXTURE_2D_ARRAY)
        int w = 0;
        int h = 0;
    };

    struct GlQ4 {
        GLuint tex_w = 0;   // GL_RGBA8UI: width = (K/8) * tiles, height = M / tiles
        GLuint tex_zs = 0;  // GL_RG16F:   width = (K/64) * tiles, height = M / tiles
        int M = 0;
        int K = 0;
        int tiles = 1;      // 1 for normal layers, 32 for lm_head (248320 = 32 * 7760)
    };

    struct GlLayer {
        bool is_full_attn = false;
        int input_norm_row = 0;
        int post_attn_norm_row = 0;

        // DeltaNet
        GlQ4 in_proj_qkv, in_proj_a, in_proj_b, in_proj_z, out_proj;
        int la_idx = 0;

        // Full GQA
        GlQ4 q_proj, k_proj, v_proj, o_proj;
        int fa_idx = 0;
        int q_norm_row = 0;
        int k_norm_row = 0;

        // MLP
        GlQ4 gate_proj, up_proj, down_proj;
    };

    bool compile_prog(const char* vs, const char* fs, GLuint& out_prog);
    TexFbo create_arr_fbo(int w, int h, GLenum internal_fmt = GL_RGBA16F, GLenum type = GL_HALF_FLOAT);
    void destroy_arr_fbo(TexFbo& tf);
    GlQ4 upload_q4(const Q4Linear& src, int tiles = 1);
    void destroy_q4(GlQ4& q);

    void draw_q4(const GlQ4& W, GLuint in_tex, GLuint res_tex, const TexFbo& dst, int L, bool add_res, int in_t_off = 0);
    void draw_rmsnorm(GLuint in_tex, const TexFbo& dst, int L, int norm_row, int in_t_off = 0);
    void clear_arr_fbo(const TexFbo& tf);

    const Qwen35Model* model_ = nullptr;
    int max_seq_ = 512;
    int max_prefill_ = 128;

    EGLDisplay dpy_ = EGL_NO_DISPLAY;
    EGLSurface surf_ = EGL_NO_SURFACE;
    EGLContext ctx_ = EGL_NO_CONTEXT;
    GLuint vao_ = 0;
    GLuint fbo_read_ = 0;
    std::string renderer_;

    // Programs + uniform locations
    GLuint p_q4_ = 0;
    GLint u_q4_in_ = -1, u_q4_res_ = -1, u_q4_w_ = -1, u_q4_zs_ = -1;
    GLint u_q4_K_ = -1, u_q4_add_res_ = -1, u_q4_lm_tiles_ = -1, u_q4_in_toff_ = -1, u_q4_splitk_ = -1;

    GLuint p_reduce_k_ = 0;
    GLint u_rk_in_ = -1, u_rk_res_ = -1, u_rk_S_ = -1, u_rk_add_res_ = -1;

    GLuint p_rms_ = 0;
    GLint u_rms_in_ = -1, u_rms_w_ = -1, u_rms_row_ = -1, u_rms_toff_ = -1;

    GLuint p_conv_ = 0;
    GLint u_conv_qkv_ = -1, u_conv_st_ = -1, u_conv_w_ = -1, u_conv_la_ = -1;

    GLuint p_conv_upd_ = 0;
    GLint u_cu_qkv_ = -1, u_cu_st_ = -1, u_cu_L_ = -1;

    GLuint p_dn_qk_ = 0;
    GLint u_dnqk_conv_ = -1, u_dnqk_t_ = -1;

    GLuint p_dn_delta_ = 0;
    GLint u_dnd_S_ = -1, u_dnd_qk_ = -1, u_dnd_conv_ = -1, u_dnd_a_ = -1, u_dnd_b_ = -1, u_dnd_p_ = -1;
    GLint u_dnd_t_ = -1, u_dnd_la_ = -1;

    GLuint p_dn_upd_s_ = 0;
    GLint u_dns_S_ = -1, u_dns_qk_ = -1, u_dns_delta_ = -1, u_dns_a_ = -1, u_dns_p_ = -1;
    GLint u_dns_t_ = -1, u_dns_la_ = -1;

    GLuint p_dn_out_ = 0;
    GLint u_dno_S_ = -1, u_dno_qk_ = -1;

    GLuint p_dn_normz_ = 0;
    GLint u_dnnz_raw_ = -1, u_dnnz_z_ = -1, u_dnnz_p_ = -1, u_dnnz_t_ = -1, u_dnnz_la_ = -1;

    GLuint p_qk_q_ = 0;
    GLint u_qkq_qkv_ = -1, u_qkq_w_ = -1, u_qkq_invf_ = -1, u_qkq_wrow_ = -1, u_qkq_spos_ = -1;

    GLuint p_qk_k_ = 0;
    GLint u_qkk_k_ = -1, u_qkk_w_ = -1, u_qkk_invf_ = -1, u_qkk_wrow_ = -1, u_qkk_spos_ = -1;

    GLuint p_copy_ = 0;
    GLint u_cp_in_ = -1, u_cp_xoff_ = -1;

    GLuint p_gqa_ = 0;
    GLint u_gqa_q_ = -1, u_gqa_qkv_ = -1, u_gqa_kc_ = -1, u_gqa_vc_ = -1, u_gqa_spos_ = -1;

    GLuint p_swiglu_ = 0;
    GLint u_swi_gate_ = -1, u_swi_up_ = -1;

    GLuint p_argmax_ = 0;
    GLint u_am_logits_ = -1, u_am_H_ = -1;

    // Static parameter textures
    GLuint tex_norms_ = 0;     // GL_RGBA32F [256, num_norm_rows]
    GLuint tex_conv_w_ = 0;    // GL_RGBA16F 2D_ARRAY [4, 18*384, 4]
    GLuint tex_la_params_ = 0; // GL_RGBA32F [36, 18]: cols 0..3=neg_A[16], 4..7=dt_bias[16], 8..39? Let's use [40, 18]
    GLuint tex_invfreq_ = 0;   // GL_RGBA32F [8, 1] (32 floats)
    GLuint dummy_arr_ = 0;     // 1x1x4 RGBA16F

    std::vector<GlLayer> layers_;
    int final_norm_row_ = 0;
    GlQ4 lm_head_;

    // Persistent states
    TexFbo conv_state_[18];    // [3, 384, 4]
    TexFbo conv_state_tmp_;    // [3, 384, 4]
    TexFbo rnn_state_[18];     // [128, 128, 4] (dk=128, h*8+dv_g=128, depth=4)
    TexFbo rnn_state_tmp_;     // [128, 128, 4]
    TexFbo k_cache_[6];        // [max_seq, 32, 4]
    TexFbo v_cache_[6];        // [max_seq, 32, 4]

    // Activation scratch textures (all folded 4-layer TEXTURE_2D_ARRAY RGBA16F)
    TexFbo t_x_;               // [max_prefill, 64, 4]  (1024 ch)
    TexFbo t_x2_;              // [max_prefill, 64, 4]  (ping-pong for residual add!)
    TexFbo t_norm_;            // [max_prefill, 64, 4]  (1024 ch)
    TexFbo t_qkv_;             // [max_prefill, 384, 4] (6144 ch, also reused for 4096 q_proj)
    TexFbo t_conv_out_;        // [max_prefill, 384, 4] (6144 ch)
    TexFbo t_a_;               // [max_prefill, 1, 4]   (16 ch)
    TexFbo t_b_;               // [max_prefill, 1, 4]   (16 ch)
    TexFbo t_z_;               // [max_prefill, 128, 4] (2048 ch)
    TexFbo t_dn_qk_;           // [2, 128, 4]           (x=0 Q_norm, x=1 K_norm)
    TexFbo t_dn_delta_;        // [1, 128, 4]           (16 heads x 128)
    TexFbo t_dn_raw_;          // [1, 128, 4]           (16 heads x 128)
    TexFbo t_q_;               // [max_prefill, 128, 4] (2048 ch)
    TexFbo t_k_;               // [max_prefill, 32, 4]  (512 ch)
    TexFbo t_v_;               // [max_prefill, 32, 4]  (512 ch)
    TexFbo t_attn_out_;        // [max_prefill, 128, 4] (2048 ch)
    TexFbo t_mlp_gate_;        // [max_prefill, 224, 4] (3584 ch)
    TexFbo t_mlp_up_;          // [max_prefill, 224, 4] (3584 ch)
    TexFbo t_mlp_act_;         // [max_prefill, 224, 4] (3584 ch)
    TexFbo t_splitk_;          // [8, 384, 4]           (Split-K=8 scratch for L=1 decode!)
    TexFbo t_logits_;          // [32, 485, 4]          (248320 logits!)

    // Single-layer RGBA32F argmax output [32, 1]
    GLuint tex_argmax_ = 0;
    GLuint fbo_argmax_ = 0;
#endif
};
