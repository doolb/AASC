#pragma once
#include "vision_onnx_loader.h"
#include <cstdint>
#include <memory>
#include <string>
#include <unordered_map>
#include <vector>

#if defined(__ANDROID__) || defined(ENABLE_GLES)
#include <EGL/egl.h>
#include <GLES3/gl3.h>
#endif

// 通用 OpenGL ES 3.0/3.2 MRT4-FP16 视觉推理上下文（兼容 Linux EGL surfaceless 与 Android Adreno）
class VisionGlesContext {
public:
    ~VisionGlesContext();

    bool init(bool allow_fp16 = true);
    void destroy();

    const std::string& device_name() const { return renderer_; }
    bool use_fp16() const { return use_fp16_; }

#if defined(__ANDROID__) || defined(ENABLE_GLES)
    EGLDisplay dpy() const { return dpy_; }
    EGLSurface surf() const { return surf_; }
    EGLContext ctx() const { return ctx_; }
    GLuint fbo_mrt4() const { return fbo_mrt4_; }
    GLuint vao() const { return vao_; }
    GLenum tex_int_fmt() const { return use_fp16_ ? GL_RGBA16F : GL_RGBA32F; }
    GLenum tex_type() const { return use_fp16_ ? GL_HALF_FLOAT : GL_FLOAT; }

    GLuint mk_tex2d(int w, int h, const void* rgba_data, bool fp16) const;
    GLuint mk_tex_arr(int w, int h, int layers) const;
    void draw_mrt4(GLuint out_tex, int w, int h, int layer_base, int total_layers) const;

    GLuint prog_conv = 0;
    GLuint prog_dw = 0;
    GLuint prog_tr = 0;
    GLuint prog_pool = 0;
    GLuint prog_elem = 0;
    GLuint prog_resize = 0;
    GLuint prog_copy = 0;
#endif

private:
#if defined(__ANDROID__) || defined(ENABLE_GLES)
    bool compile_prog(const char* vs, const char* fs, GLuint& out_p);
    bool probe_fp16_mrt4();

    EGLDisplay dpy_ = EGL_NO_DISPLAY;
    EGLSurface surf_ = EGL_NO_SURFACE;
    EGLContext ctx_ = EGL_NO_CONTEXT;
    GLuint fbo_mrt4_ = 0;
    GLuint vao_ = 0;
#endif
    bool use_fp16_ = false;
    std::string renderer_;
};

// 单个 ONNX 模型的 OpenGL ES MRT4-FP16 推理会话（直接加载原始 .onnx，与 Vulkan 后端共用 VisionOnnxModel）
class VisionGlesSession {
public:
    ~VisionGlesSession();

    bool load(VisionGlesContext* ctx, const std::string& onnx_path);
    void destroy();

    bool run(const float* input_data, const std::vector<int64_t>& input_dims,
             std::vector<float>& output_data, std::vector<int64_t>& output_dims,
             double* gpu_ms = nullptr);

    const VisionOnnxModel& model() const { return model_; }

private:
#if defined(__ANDROID__) || defined(ENABLE_GLES)
    struct GlConvWeights {
        GLuint w_tex = 0;
        GLuint b_tex = 0;
        int oc = 0, ic = 0, kh = 1, kw = 1, group = 1;
        bool has_bias = false;
    };

    struct TexSlot {
        std::vector<int64_t> dims;
        GLuint tex = 0;          // 若 on_gpu=true，为 GL_TEXTURE_2D_ARRAY(W, H, ceil(C/4))
        int tex_w = 0, tex_h = 0, tex_c4 = 0;
        bool on_gpu = false;
        bool is_const = false;
        bool is_int_const = false;
        std::vector<float> host_f32;
        std::vector<int64_t> host_i64;
    };

    void upload_to_gpu(TexSlot& s);
    void download_to_host(TexSlot& s);
    GLuint acquire_tex(int w, int h, int c4, std::vector<std::tuple<int,int,int,GLuint,bool>>& pool);

    std::unordered_map<size_t, GlConvWeights> conv_weights_;
    std::unordered_map<std::string, GLuint> const_tex_;
    std::vector<std::tuple<int,int,int,GLuint,bool>> tex_pool_;
#endif
    VisionGlesContext* ctx_ = nullptr;
    VisionOnnxModel model_;
};
