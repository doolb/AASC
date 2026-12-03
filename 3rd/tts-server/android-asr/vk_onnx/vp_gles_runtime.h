#pragma once
#include "vp_onnx_loader.h"
#include <cstdint>
#include <string>
#include <vector>

#if defined(__ANDROID__) || defined(ENABLE_GLES)
#include <EGL/egl.h>
#include <GLES3/gl3.h>
#endif

// Native Offscreen EGL + OpenGL ES 3.0/3.2 MRT4 (16 output channels/pass) runtime for ERes2Net-base.
// All activations live in RGBA16F (or RGBA32F) TEXTURE_2D_ARRAY(W, H, C4) with zero-copy Split & Concat.
class VpGlesRuntime {
public:
    VpGlesRuntime() = default;
    ~VpGlesRuntime();

    bool init(const Eres2NetModel& model, int initial_max_T = 400, bool allow_fp16 = true, bool low_priority = false);
    bool run(const float* x_t80, int T, std::vector<float>& emb_out);
    void destroy();

    const char* device_name() const { return renderer_.c_str(); }
    const std::string& tier_label() const { return tier_label_; }

private:
#if defined(__ANDROID__) || defined(ENABLE_GLES)
    struct GlConv {
        int C_out = 0, C_in = 0, kH = 1, kW = 1, stride = 1;
        GLuint w_tex = 0; // (ic4*4*kH*kW, oc4)
        GLuint b_tex = 0; // (oc4, 1)
    };
    struct GlAff { GlConv att0, att3; };
    struct GlBlock {
        GlConv conv1, convs0, convs1, conv3, shortcut;
        bool has_aff = false, has_shortcut = false;
        GlAff aff;
    };
    struct TexFbo { GLuint tex = 0, fbo = 0; };
    struct StageTex {
        TexFbo a, b, t, y0, y1, sc, fuse, aff;
    };
    struct Prog1x1 {
        GLuint p = 0;
        GLint uInA=-1, uInB=-1, uRes=-1, uW=-1, uBias=-1;
        GLint uHin=-1, uHout=-1, uInAC4=-1, uInBC4=-1, uStride=-1, uAct=-1, uAddRes=-1, uInAOff=-1, uInBOff=-1;
    };
    struct Prog3x3 {
        GLuint p = 0;
        GLint uInA=-1, uInB=-1, uW=-1, uBias=-1;
        GLint uHin=-1, uWin=-1, uHout=-1, uInC4=-1, uStride=-1, uAct=-1, uAddInB=-1, uInAOff=-1, uInBOff=-1;
    };
    struct ProgPool {
        GLuint p = 0;
        GLint uIn=-1, uW=-1;
    };

    bool compile(const char* vs, const char* fs, GLuint& out_p);
    bool probe_fp16_mrt4();
    GLuint mk_tex2d(int w, int h, GLenum int_fmt, GLenum fmt, GLenum type, const void* data);
    GLuint mk_tex_arr(int w, int h, int d, GLenum int_fmt, GLenum fmt, GLenum type);
    TexFbo mk_rt_arr(int w, int h, GLenum int_fmt, GLenum fmt, GLenum type);
    GlConv upload_conv(const VpConvLayer& src);
    bool ensure_capacity(int need_T);
    void destroy_stage_tex(StageTex& s);

    void draw_mrt4(const TexFbo& out_rt, int w, int h_folded);
    void run_1x1(GLuint inA, GLuint inB, GLuint res, const TexFbo& out_rt,
                 int Hin, int Hout, int Wout, const GlConv& c,
                 int inA_c4, int inB_c4, int act, int add_res, int inA_off, int inB_off);
    void run_3x3(GLuint inA, GLuint inB, const TexFbo& out_rt,
                 int Hin, int Win, int Hout, int Wout, const GlConv& c,
                 int act, int add_inB, int inA_off, int inB_off);

    EGLDisplay dpy_ = EGL_NO_DISPLAY;
    EGLSurface surf_ = EGL_NO_SURFACE;
    EGLContext ctx_ = EGL_NO_CONTEXT;
    bool use_fp16_ = false;
    bool low_priority_ = false;
    GLuint fbo_ = 0, fbo_mrt4_ = 0, vao_ = 0, dummy_arr_ = 0;
    Prog1x1 p1x1_;
    Prog3x3 p3x3_;
    ProgPool ppool_;

    GlConv stem_, ds1_, ds2_, ds3_;
    GlAff fuse12_, fuse123_, fuse1234_;
    std::vector<GlBlock> layer1_, layer2_, layer3_, layer4_;
    std::vector<GLuint> model_texs_;

    GLuint t_in_ = 0, t_pool_ = 0;
    StageTex st1_, st2_, st3_, st4_;
    int max_T_ = 0;
    Eres2NetModel seg1_host_;
#endif
    std::string renderer_ = "OpenGL ES";
    std::string tier_label_ = "OpenGL MRT4-FP16";
};
