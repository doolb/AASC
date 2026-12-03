#pragma once
#include "onnx_loader.h"
#include <cstdint>
#include <string>
#include <vector>

#if defined(__ANDROID__) || defined(ENABLE_GLES)
#include <EGL/egl.h>
#include <GLES3/gl3.h>
#endif

// Native Offscreen EGL + OpenGL ES 3.0/3.2 MRT4 + Full RGBA16F Texture Runtime.
// Direct C++ 1:1 port of our WebGL2 MRT4+FP16 engine (200ms on 778G / 315ms on 835) with ZERO browser/JS/ANGLE overhead!
// Automatically acquires/releases EGLContext via RAII around each call so any thread can safely invoke it.
class GlesSenseVoiceRuntime {
public:
    GlesSenseVoiceRuntime() = default;
    ~GlesSenseVoiceRuntime();

    bool init(const SenseVoiceModel& model, uint32_t initial_max_T, bool allow_fp16 = true, bool low_priority = false);
    bool run_argmax(const float* x_in, uint32_t T_raw, uint32_t lang_id, uint32_t text_norm_id,
                    std::vector<int32_t>& ids_out);
    void destroy();

    const char* device_name() const { return renderer_.c_str(); }
    const std::string& tier_label() const { return tier_label_; }
    bool is_low_priority() const { return low_priority_; }
    bool has_hw_low_priority() const { return hw_low_priority_; }
    uint32_t vocab_size() const { return ctc_lo_N_; }

private:
#if defined(__ANDROID__) || defined(ENABLE_GLES)
    struct GlProg {
        GLuint prog = 0;
        GLint uA = -1, uW = -1, uBias = -1, uRes1 = -1, uRes2 = -1;
        GLint uK4 = -1, uScale255 = -1, uZpNorm = -1, uFlags = -1;
        GLint uXin = -1, uEmbed = -1, uT = -1, uLangId = -1, uTextNormId = -1;
        GLint uX = -1, uD4 = -1, uInvD = -1, uEps = -1, uStats = -1, uGB = -1;
        GLint uQkv = -1, uScale = -1, uScores = -1, uRowStats = -1, uSrc = -1;
        GLint uLogits = -1, uPrev = -1, uColOffset = -1, uChunkN4 = -1, uVocabSize = -1, uHasPrev = -1;
    };

    struct GlLN {
        int32_t D4 = 0;
        float invD = 0.0f;
        float eps = 1e-5f;
        GLuint gb_tex = 0;
    };

    struct GlQLChunk {
        int32_t col_offset = 0;
        int32_t n4 = 0;
        GLuint w_tex = 0;
        GLuint b_tex = 0;
    };

    struct GlQL {
        int32_t K4 = 0;
        int32_t N = 0;
        float scale255 = 0.0f;
        float zp_norm = 0.0f;
        std::vector<GlQLChunk> chunks;
    };

    struct GlSanmLayer {
        GlLN norm1;
        GlQL qkv;
        GLuint fsmn_tex = 0;
        GlQL out;
        bool has_attn_residual = true;
        GlLN norm2;
        GlQL ff1;
        GlQL ff2;
    };

    bool compile_program(const char* vs_src, const char* fs_src, GlProg& out);
    bool probe_fp16_mrt4();
    GLuint create_tex2d(int w, int h, GLenum int_fmt, GLenum fmt, GLenum type, const void* data);
    GLuint create_tex2d_array(int w, int h, int d, GLenum int_fmt, GLenum fmt, GLenum type);
    GlLN upload_ln(const SenseVoiceModel& model, const LayerNormDesc& ln);
    GlQL upload_ql(const SenseVoiceModel& model, const QLinearDesc& ql);
    bool ensure_activation_capacity(uint32_t need_T);

    void bind_tex2d(int unit, GLuint tex);
    void bind_tex_arr(int unit, GLuint tex);
    void unbind_all();
    void draw_to_2d(GLuint out_tex, int w, int h);
    void draw_to_mrt4(GLuint out_tex_arr, int w, int h);
    void run_layernorm(GLuint in_tex_arr, GLuint out_tex_arr, int T, int T4, const GlLN& ln);
    void run_qlinear_chunk(GLuint in_tex_arr, GLuint out_tex_arr, int T4, const GlQL& ql, const GlQLChunk& ch,
                           int flags, GLuint res1_arr = 0, GLuint res2_arr = 0);
    void run_sanm_layer(const GlSanmLayer& L, int T, int T4, GLuint x_arr);

    EGLDisplay dpy_ = EGL_NO_DISPLAY;
    EGLSurface surf_ = EGL_NO_SURFACE;
    EGLContext ctx_ = EGL_NO_CONTEXT;

    bool use_fp16_ = false;
    bool low_priority_ = false;
    bool hw_low_priority_ = false;
    int max_tex_size_ = 4096;
    GLuint fbo_ = 0;
    GLuint fbo_mrt4_ = 0;
    GLuint vao_ = 0;
    GLuint dummy_tex_arr_ = 0;
    GLuint embed_tex_ = 0;

    GlProg p_embed_, p_ln_stats_, p_ln_apply_, p_qlinear_;
    GlProg p_mha_qk_, p_sm_stats_, p_mha_pv_, p_fsmn_, p_copy_, p_argmax_;

    std::vector<GlSanmLayer> encoders_;
    GlLN after_norm_;
    std::vector<GlSanmLayer> tp_encoders_;
    GlLN tp_norm_;
    GlQL ctc_lo_;
    std::vector<GLuint> model_textures_;

    // Activation textures
    GLuint t_xin_ = 0, t_x_ = 0, t_x2_ = 0, t_h_ = 0;
    GLuint t_ln_stats_ = 0, t_qkv_ = 0, t_scores_ = 0, t_row_stats_ = 0;
    GLuint t_ctx_ = 0, t_fsmn_ = 0, t_ff1_ = 0, t_logits_ = 0;
    GLuint t_argmax_a_ = 0, t_argmax_b_ = 0;
    uint32_t max_T_ = 0;

    struct BoundSlot { int unit; GLenum target; };
    std::vector<BoundSlot> bound_slots_;
#endif
    std::string renderer_ = "OpenGL ES";
    std::string tier_label_ = "OpenGL MRT4-FP16";
    uint32_t ctc_lo_N_ = 25055;
};
