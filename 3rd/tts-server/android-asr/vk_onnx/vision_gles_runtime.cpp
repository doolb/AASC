#include "vision_gles_runtime.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <tuple>

#if defined(__ANDROID__) || defined(ENABLE_GLES)

#include "vision_gles_shaders.h"

namespace {

struct VisionEglGuard {
    EGLDisplay dpy;
    EGLDisplay prev_dpy;
    EGLSurface prev_draw, prev_read;
    EGLContext prev_ctx;
    bool ok = false;
    VisionEglGuard(EGLDisplay d, EGLSurface s, EGLContext c) : dpy(d) {
        prev_dpy = eglGetCurrentDisplay();
        prev_draw = eglGetCurrentSurface(EGL_DRAW);
        prev_read = eglGetCurrentSurface(EGL_READ);
        prev_ctx = eglGetCurrentContext();
        ok = (eglMakeCurrent(dpy, s, s, c) == EGL_TRUE);
    }
    ~VisionEglGuard() {
        if (ok) {
            if (prev_dpy != EGL_NO_DISPLAY && prev_ctx != EGL_NO_CONTEXT) {
                eglMakeCurrent(prev_dpy, prev_draw, prev_read, prev_ctx);
            } else {
                eglMakeCurrent(dpy, EGL_NO_SURFACE, EGL_NO_SURFACE, EGL_NO_CONTEXT);
            }
        }
    }
};

uint16_t gl_f32_to_f16(float v) {
    uint32_t x = 0;
    std::memcpy(&x, &v, 4);
    uint32_t s = (x >> 16) & 0x8000u;
    int32_t e = int32_t((x >> 23) & 0xFFu) - 127 + 15;
    uint32_t m = x & 0x007FFFFFu;
    if (e <= 0) {
        if (e < -10) return static_cast<uint16_t>(s);
        m = (m | 0x00800000u) >> (1 - e);
        return static_cast<uint16_t>(s | ((m + 0x00001000u) >> 13));
    }
    if (e >= 31) return static_cast<uint16_t>(s | 0x7C00u);
    return static_cast<uint16_t>(s + (uint32_t(e) << 10) + ((m + 0x00001000u) >> 13));
}

size_t gl_numel(const std::vector<int64_t>& d) {
    size_t n = 1;
    for (auto v : d) n *= static_cast<size_t>(v > 0 ? v : 1);
    return n;
}

std::vector<int64_t> gl_bcast_shape(const std::vector<int64_t>& a, const std::vector<int64_t>& b) {
    size_t r = std::max(a.size(), b.size());
    std::vector<int64_t> out(r, 1);
    for (size_t i = 0; i < r; ++i) {
        int64_t da = (i + a.size() >= r) ? a[i + a.size() - r] : 1;
        int64_t db = (i + b.size() >= r) ? b[i + b.size() - r] : 1;
        out[i] = std::max(da, db);
    }
    return out;
}

bool is_4d_b1(const std::vector<int64_t>& d) {
    return d.size() == 4 && d[0] == 1 && d[1] > 0 && d[2] > 0 && d[3] > 0;
}

bool is_software_renderer(const std::string& name) {
    std::string low = name;
    for (auto& c : low) if (c >= 'A' && c <= 'Z') c = char(c - 'A' + 'a');
    return low.find("llvmpipe") != std::string::npos ||
           low.find("softpipe") != std::string::npos ||
           low.find("swiftshader") != std::string::npos;
}

} // namespace

// ===================== VisionGlesContext =====================

VisionGlesContext::~VisionGlesContext() { destroy(); }

bool VisionGlesContext::compile_prog(const char* vs_src, const char* fs_src, GLuint& out_p) {
    auto comp = [](GLenum type, const char* src) -> GLuint {
        GLuint s = glCreateShader(type);
        glShaderSource(s, 1, &src, nullptr);
        glCompileShader(s);
        GLint ok = 0;
        glGetShaderiv(s, GL_COMPILE_STATUS, &ok);
        if (!ok) {
            char log[1024];
            glGetShaderInfoLog(s, sizeof(log), nullptr, log);
            fprintf(stderr, "[vision_gles] shader error: %s\n", log);
            glDeleteShader(s);
            return 0;
        }
        return s;
    };
    GLuint vs = comp(GL_VERTEX_SHADER, vs_src);
    GLuint fs = comp(GL_FRAGMENT_SHADER, fs_src);
    if (!vs || !fs) { if (vs) glDeleteShader(vs); if (fs) glDeleteShader(fs); return false; }
    GLuint p = glCreateProgram();
    glAttachShader(p, vs);
    glAttachShader(p, fs);
    glLinkProgram(p);
    glDeleteShader(vs);
    glDeleteShader(fs);
    GLint ok = 0;
    glGetProgramiv(p, GL_LINK_STATUS, &ok);
    if (!ok) {
        char log[1024];
        glGetProgramInfoLog(p, sizeof(log), nullptr, log);
        fprintf(stderr, "[vision_gles] link error: %s\n", log);
        glDeleteProgram(p);
        return false;
    }
    out_p = p;
    return true;
}

GLuint VisionGlesContext::mk_tex2d(int w, int h, const void* rgba_data, bool fp16) const {
    GLuint t = 0;
    glGenTextures(1, &t);
    glBindTexture(GL_TEXTURE_2D, t);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
    glTexImage2D(GL_TEXTURE_2D, 0, fp16 ? GL_RGBA16F : GL_RGBA32F, w, h, 0,
                 GL_RGBA, fp16 ? GL_HALF_FLOAT : GL_FLOAT, rgba_data);
    return t;
}

GLuint VisionGlesContext::mk_tex_arr(int w, int h, int layers) const {
    GLuint t = 0;
    glGenTextures(1, &t);
    glBindTexture(GL_TEXTURE_2D_ARRAY, t);
    glTexParameteri(GL_TEXTURE_2D_ARRAY, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D_ARRAY, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D_ARRAY, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D_ARRAY, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
    glTexImage3D(GL_TEXTURE_2D_ARRAY, 0, tex_int_fmt(), w, h, layers, 0, GL_RGBA, tex_type(), nullptr);
    return t;
}

bool VisionGlesContext::probe_fp16_mrt4() {
    GLuint t = 0;
    glGenTextures(1, &t);
    glBindTexture(GL_TEXTURE_2D_ARRAY, t);
    glTexImage3D(GL_TEXTURE_2D_ARRAY, 0, GL_RGBA16F, 2, 2, 4, 0, GL_RGBA, GL_HALF_FLOAT, nullptr);
    glBindFramebuffer(GL_FRAMEBUFFER, fbo_mrt4_);
    GLenum bufs[4] = {GL_COLOR_ATTACHMENT0, GL_COLOR_ATTACHMENT1, GL_COLOR_ATTACHMENT2, GL_COLOR_ATTACHMENT3};
    for (int i = 0; i < 4; ++i) glFramebufferTextureLayer(GL_FRAMEBUFFER, bufs[i], t, 0, i);
    glDrawBuffers(4, bufs);
    GLenum st = glCheckFramebufferStatus(GL_FRAMEBUFFER);
    for (int i = 0; i < 4; ++i) glFramebufferTextureLayer(GL_FRAMEBUFFER, bufs[i], 0, 0, 0);
    glDeleteTextures(1, &t);
    return st == GL_FRAMEBUFFER_COMPLETE;
}

void VisionGlesContext::draw_mrt4(GLuint out_tex, int w, int h, int layer_base, int total_layers) const {
    int n = std::min(4, total_layers - layer_base);
    if (n <= 0) return;
    glBindFramebuffer(GL_FRAMEBUFFER, fbo_mrt4_);
    GLenum bufs[4] = {GL_COLOR_ATTACHMENT0, GL_COLOR_ATTACHMENT1, GL_COLOR_ATTACHMENT2, GL_COLOR_ATTACHMENT3};
    for (int i = 0; i < 4; ++i) {
        if (i < n) {
            glFramebufferTextureLayer(GL_FRAMEBUFFER, bufs[i], out_tex, 0, layer_base + i);
        } else {
            glFramebufferTextureLayer(GL_FRAMEBUFFER, bufs[i], 0, 0, 0);
            bufs[i] = GL_NONE;
        }
    }
    glDrawBuffers(4, bufs);
    glViewport(0, 0, w, h);
    glBindVertexArray(vao_);
    glDrawArrays(GL_TRIANGLES, 0, 3);
}

bool VisionGlesContext::init(bool allow_fp16) {
    destroy();
    dpy_ = eglGetDisplay(EGL_DEFAULT_DISPLAY);
    if (dpy_ == EGL_NO_DISPLAY) return false;
    if (!eglInitialize(dpy_, nullptr, nullptr)) return false;

    const EGLint cfg_attrs[] = {
        EGL_RENDERABLE_TYPE, EGL_OPENGL_ES3_BIT,
        EGL_SURFACE_TYPE, EGL_PBUFFER_BIT,
        EGL_RED_SIZE, 8, EGL_GREEN_SIZE, 8, EGL_BLUE_SIZE, 8, EGL_ALPHA_SIZE, 8,
        EGL_NONE
    };
    EGLConfig cfg = nullptr;
    EGLint num_cfg = 0;
    if (!eglChooseConfig(dpy_, cfg_attrs, &cfg, 1, &num_cfg) || num_cfg < 1) {
        const EGLint fallback_attrs[] = {EGL_RENDERABLE_TYPE, EGL_OPENGL_ES3_BIT, EGL_NONE};
        if (!eglChooseConfig(dpy_, fallback_attrs, &cfg, 1, &num_cfg) || num_cfg < 1) {
            destroy();
            return false;
        }
    }

    const EGLint ctx_attrs[] = {EGL_CONTEXT_CLIENT_VERSION, 3, EGL_NONE};
    ctx_ = eglCreateContext(dpy_, cfg, EGL_NO_CONTEXT, ctx_attrs);
    if (ctx_ == EGL_NO_CONTEXT) { destroy(); return false; }

    const EGLint pbuf_attrs[] = {EGL_WIDTH, 1, EGL_HEIGHT, 1, EGL_NONE};
    surf_ = eglCreatePbufferSurface(dpy_, cfg, pbuf_attrs);

    VisionEglGuard guard(dpy_, surf_, ctx_);
    if (!guard.ok) { destroy(); return false; }

    const char* rend = reinterpret_cast<const char*>(glGetString(GL_RENDERER));
    renderer_ = rend ? rend : "OpenGL ES";
    if (is_software_renderer(renderer_)) {
        fprintf(stderr, "[vision_gles] rejecting software renderer: %s\n", renderer_.c_str());
        destroy();
        return false;
    }

    glGenFramebuffers(1, &fbo_mrt4_);
    glGenVertexArrays(1, &vao_);
    use_fp16_ = allow_fp16 && probe_fp16_mrt4();
    glDisable(GL_DEPTH_TEST);
    glDisable(GL_BLEND);
    glDisable(GL_CULL_FACE);

    if (!compile_prog(VISION_GLES_VS, VISION_CONV_MRT4_FS, prog_conv)) { destroy(); return false; }
    if (!compile_prog(VISION_GLES_VS, VISION_CONV_DW_MRT4_FS, prog_dw)) { destroy(); return false; }
    if (!compile_prog(VISION_GLES_VS, VISION_CONV_TR_MRT4_FS, prog_tr)) { destroy(); return false; }
    if (!compile_prog(VISION_GLES_VS, VISION_POOL_MRT4_FS, prog_pool)) { destroy(); return false; }
    if (!compile_prog(VISION_GLES_VS, VISION_ELEM_MRT4_FS, prog_elem)) { destroy(); return false; }
    if (!compile_prog(VISION_GLES_VS, VISION_RESIZE_MRT4_FS, prog_resize)) { destroy(); return false; }
    if (!compile_prog(VISION_GLES_VS, VISION_COPY_MRT4_FS, prog_copy)) { destroy(); return false; }
    return true;
}

void VisionGlesContext::destroy() {
    if (dpy_ != EGL_NO_DISPLAY && ctx_ != EGL_NO_CONTEXT) {
        VisionEglGuard guard(dpy_, surf_, ctx_);
        if (guard.ok) {
            auto dp = [](GLuint& p) { if (p) { glDeleteProgram(p); p = 0; } };
            dp(prog_conv); dp(prog_dw); dp(prog_tr); dp(prog_pool); dp(prog_elem); dp(prog_resize); dp(prog_copy);
            if (fbo_mrt4_) { glDeleteFramebuffers(1, &fbo_mrt4_); fbo_mrt4_ = 0; }
            if (vao_) { glDeleteVertexArrays(1, &vao_); vao_ = 0; }
        }
    }
    if (dpy_ != EGL_NO_DISPLAY) {
        if (surf_ != EGL_NO_SURFACE) eglDestroySurface(dpy_, surf_);
        if (ctx_ != EGL_NO_CONTEXT) eglDestroyContext(dpy_, ctx_);
    }
    surf_ = EGL_NO_SURFACE;
    ctx_ = EGL_NO_CONTEXT;
    dpy_ = EGL_NO_DISPLAY;
}

// ===================== VisionGlesSession =====================

VisionGlesSession::~VisionGlesSession() { destroy(); }

void VisionGlesSession::destroy() {
    if (ctx_ && ctx_->dpy() != EGL_NO_DISPLAY && ctx_->ctx() != EGL_NO_CONTEXT) {
        VisionEglGuard guard(ctx_->dpy(), ctx_->surf(), ctx_->ctx());
        if (guard.ok) {
            for (auto& kv : conv_weights_) {
                if (kv.second.w_tex) glDeleteTextures(1, &kv.second.w_tex);
                if (kv.second.b_tex) glDeleteTextures(1, &kv.second.b_tex);
            }
            for (auto& kv : const_tex_) if (kv.second) glDeleteTextures(1, &kv.second);
            for (auto& e : tex_pool_) if (std::get<3>(e)) glDeleteTextures(1, &std::get<3>(e));
        }
    }
    conv_weights_.clear();
    const_tex_.clear();
    tex_pool_.clear();
    ctx_ = nullptr;
}

bool VisionGlesSession::load(VisionGlesContext* ctx, const std::string& onnx_path) {
    destroy();
    ctx_ = ctx;
    if (!ctx_ || !model_.load(onnx_path)) return false;

    VisionEglGuard guard(ctx_->dpy(), ctx_->surf(), ctx_->ctx());
    if (!guard.ok) return false;
    const bool fp16 = ctx_->use_fp16();

    auto make_tex_f32 = [&](int w, int h, const std::vector<float>& rgba_f32) -> GLuint {
        if (fp16) {
            std::vector<uint16_t> hdata(rgba_f32.size());
            for (size_t i = 0; i < rgba_f32.size(); ++i) hdata[i] = gl_f32_to_f16(rgba_f32[i]);
            return ctx_->mk_tex2d(w, h, hdata.data(), true);
        }
        return ctx_->mk_tex2d(w, h, rgba_f32.data(), false);
    };

    for (size_t i = 0; i < model_.nodes.size(); ++i) {
        const auto& n = model_.nodes[i];
        if (n.op_type == "Conv" && n.inputs.size() >= 2) {
            const auto& wt = model_.initializers[n.inputs[1]];
            if (wt.dims.size() != 4) return false;
            GlConvWeights cw;
            cw.oc = static_cast<int>(wt.dims[0]);
            cw.ic = static_cast<int>(wt.dims[1]);
            cw.kh = static_cast<int>(wt.dims[2]);
            cw.kw = static_cast<int>(wt.dims[3]);
            cw.group = static_cast<int>(n.group);
            int oc4 = (cw.oc + 3) / 4;
            if (cw.group == cw.oc && cw.ic == 1 && cw.group > 1) {
                int khw = cw.kh * cw.kw;
                std::vector<float> buf(size_t(oc4) * khw * 4, 0.0f);
                for (int c = 0; c < cw.oc; ++c) {
                    int c4 = c / 4, cc = c % 4;
                    for (int k = 0; k < khw; ++k) {
                        buf[(size_t(c4) * khw + k) * 4 + cc] = wt.f32[size_t(c) * khw + k];
                    }
                }
                cw.w_tex = make_tex_f32(khw, oc4, buf);
            } else {
                int ic4 = (cw.ic + 3) / 4;
                int khw = cw.kh * cw.kw;
                int tex_w = ic4 * 4 * khw;
                std::vector<float> buf(size_t(oc4) * tex_w * 4, 0.0f);
                for (int oc = 0; oc < cw.oc; ++oc) {
                    int c4 = oc / 4, cc = oc % 4;
                    for (int ic = 0; ic < cw.ic; ++ic) {
                        for (int k = 0; k < khw; ++k) {
                            int wx = k * (ic4 * 4) + ic;
                            buf[(size_t(c4) * tex_w + wx) * 4 + cc] = wt.f32[(size_t(oc) * cw.ic + ic) * khw + k];
                        }
                    }
                }
                cw.w_tex = make_tex_f32(tex_w, oc4, buf);
            }
            if (n.inputs.size() >= 3 && !n.inputs[2].empty() && model_.initializers.count(n.inputs[2])) {
                const auto& bt = model_.initializers[n.inputs[2]];
                std::vector<float> bbuf(size_t(oc4) * 4, 0.0f);
                for (int c = 0; c < cw.oc && c < static_cast<int>(bt.f32.size()); ++c) bbuf[c] = bt.f32[c];
                cw.b_tex = make_tex_f32(oc4, 1, bbuf);
                cw.has_bias = true;
            }
            conv_weights_[i] = cw;
        } else if (n.op_type == "ConvTranspose" && n.inputs.size() >= 2) {
            const auto& wt = model_.initializers[n.inputs[1]]; // [IC, OC, KH, KW]
            GlConvWeights cw;
            cw.ic = static_cast<int>(wt.dims[0]);
            cw.oc = static_cast<int>(wt.dims[1]);
            cw.kh = static_cast<int>(wt.dims[2]);
            cw.kw = static_cast<int>(wt.dims[3]);
            int oc4 = (cw.oc + 3) / 4;
            int ic4 = (cw.ic + 3) / 4;
            int khw = cw.kh * cw.kw;
            int tex_w = ic4 * 4 * khw;
            std::vector<float> buf(size_t(oc4) * tex_w * 4, 0.0f);
            for (int ic = 0; ic < cw.ic; ++ic) {
                for (int oc = 0; oc < cw.oc; ++oc) {
                    int c4 = oc / 4, cc = oc % 4;
                    for (int k = 0; k < khw; ++k) {
                        int wx = k * (ic4 * 4) + ic;
                        buf[(size_t(c4) * tex_w + wx) * 4 + cc] = wt.f32[(size_t(ic) * cw.oc + oc) * khw + k];
                    }
                }
            }
            cw.w_tex = make_tex_f32(tex_w, oc4, buf);
            if (n.inputs.size() >= 3 && !n.inputs[2].empty() && model_.initializers.count(n.inputs[2])) {
                const auto& bt = model_.initializers[n.inputs[2]];
                std::vector<float> bbuf(size_t(oc4) * 4, 0.0f);
                for (int c = 0; c < cw.oc && c < static_cast<int>(bt.f32.size()); ++c) bbuf[c] = bt.f32[c];
                cw.b_tex = make_tex_f32(oc4, 1, bbuf);
                cw.has_bias = true;
            }
            conv_weights_[i] = cw;
        }
    }
    return true;
}

GLuint VisionGlesSession::acquire_tex(int w, int h, int c4, std::vector<std::tuple<int,int,int,GLuint,bool>>& pool) {
    for (auto& e : pool) {
        if (!std::get<4>(e) && std::get<0>(e) == w && std::get<1>(e) == h && std::get<2>(e) == c4) {
            std::get<4>(e) = true;
            return std::get<3>(e);
        }
    }
    GLuint t = ctx_->mk_tex_arr(w, h, c4);
    pool.emplace_back(w, h, c4, t, true);
    return t;
}

void VisionGlesSession::upload_to_gpu(TexSlot& s) {
    if (s.on_gpu) return;
    int C = 1, H = 1, W = 1;
    if (s.dims.size() == 4) { C = int(s.dims[1]); H = int(s.dims[2]); W = int(s.dims[3]); }
    else if (s.dims.size() == 1) { C = int(s.dims[0]); }
    int c4 = (C + 3) / 4;
    if (!s.tex) s.tex = acquire_tex(W, H, c4, tex_pool_);
    s.tex_w = W; s.tex_h = H; s.tex_c4 = c4;
    std::vector<float> packed(size_t(c4) * H * W * 4, 0.0f);
    size_t hw = size_t(H) * W;
    for (int c = 0; c < C; ++c) {
        int l = c / 4, ch = c % 4;
        const float* sp = s.host_f32.data() + size_t(c) * hw;
        float* dp = packed.data() + size_t(l) * hw * 4 + ch;
        for (size_t p = 0; p < hw; ++p) dp[p * 4] = sp[p];
    }
    // 若为标量 [1,1,1,1]，广播至 xyzw 方便逐元素着色器直接读取
    if (C == 1 && H == 1 && W == 1 && !s.host_f32.empty()) {
        packed[0] = packed[1] = packed[2] = packed[3] = s.host_f32[0];
    }
    glBindTexture(GL_TEXTURE_2D_ARRAY, s.tex);
    if (ctx_->use_fp16()) {
        std::vector<uint16_t> hbuf(packed.size());
        for (size_t i = 0; i < packed.size(); ++i) hbuf[i] = gl_f32_to_f16(packed[i]);
        glTexSubImage3D(GL_TEXTURE_2D_ARRAY, 0, 0, 0, 0, W, H, c4, GL_RGBA, GL_HALF_FLOAT, hbuf.data());
    } else {
        glTexSubImage3D(GL_TEXTURE_2D_ARRAY, 0, 0, 0, 0, W, H, c4, GL_RGBA, GL_FLOAT, packed.data());
    }
    s.on_gpu = true;
}

void VisionGlesSession::download_to_host(TexSlot& s) {
    if (!s.on_gpu) return;
    int C = int(s.dims[1]), H = int(s.dims[2]), W = int(s.dims[3]);
    int c4 = s.tex_c4;
    size_t hw = size_t(H) * W;
    s.host_f32.assign(size_t(C) * hw, 0.0f);
    std::vector<float> layer_rgba(hw * 4);
    glBindFramebuffer(GL_FRAMEBUFFER, ctx_->fbo_mrt4());
    for (int l = 0; l < c4; ++l) {
        glFramebufferTextureLayer(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, s.tex, 0, l);
        glReadBuffer(GL_COLOR_ATTACHMENT0);
        glReadPixels(0, 0, W, H, GL_RGBA, GL_FLOAT, layer_rgba.data());
        for (int ch = 0; ch < 4; ++ch) {
            int c = l * 4 + ch;
            if (c >= C) break;
            float* dp = s.host_f32.data() + size_t(c) * hw;
            for (size_t p = 0; p < hw; ++p) dp[p] = layer_rgba[p * 4 + ch];
        }
    }
    s.on_gpu = false;
}

bool VisionGlesSession::run(const float* input_data, const std::vector<int64_t>& input_dims,
                            std::vector<float>& output_data, std::vector<int64_t>& output_dims,
                            double* gpu_ms) {
    if (!ctx_ || model_.nodes.empty()) return false;
    VisionEglGuard guard(ctx_->dpy(), ctx_->surf(), ctx_->ctx());
    if (!guard.ok) return false;

    auto t0 = std::chrono::steady_clock::now();
    for (auto& e : tex_pool_) std::get<4>(e) = false;

    std::unordered_map<std::string, TexSlot> slots;
    // 计算最后消费节点以便释放纹理池
    std::unordered_map<std::string, size_t> last_use;
    for (size_t i = 0; i < model_.nodes.size(); ++i)
        for (const auto& in : model_.nodes[i].inputs) if (!in.empty()) last_use[in] = i;
    const std::string& out_name = model_.outputs[0].name;
    last_use[out_name] = model_.nodes.size();

    // 初始化输入与常量
    {
        TexSlot in_s;
        in_s.dims = input_dims;
        in_s.host_f32.assign(input_data, input_data + gl_numel(input_dims));
        upload_to_gpu(in_s);
        slots[model_.inputs[0].name] = std::move(in_s);
    }
    for (const auto& kv : model_.initializers) {
        TexSlot cs;
        cs.dims = kv.second.dims;
        cs.is_const = true;
        cs.host_f32 = kv.second.f32;
        if (kv.second.data_type == 6 || kv.second.data_type == 7 || !kv.second.i64.empty()) {
            cs.is_int_const = true;
            cs.host_i64 = kv.second.i64;
        }
        slots[kv.first] = std::move(cs);
    }

    auto release_dead = [&](size_t step) {
        for (auto& kv : slots) {
            if (kv.second.is_const || !kv.second.on_gpu || !kv.second.tex) continue;
            auto it = last_use.find(kv.first);
            if (it != last_use.end() && it->second <= step) {
                for (auto& e : tex_pool_) {
                    if (std::get<3>(e) == kv.second.tex) { std::get<4>(e) = false; break; }
                }
                kv.second.tex = 0;
                kv.second.on_gpu = false;
            }
        }
    };

    for (size_t i = 0; i < model_.nodes.size(); ++i) {
        const auto& n = model_.nodes[i];
        const std::string& op = n.op_type;

        if (op == "Conv" || op == "ConvTranspose") {
            auto& s0 = slots[n.inputs[0]];
            upload_to_gpu(s0);
            const auto& cw = conv_weights_[i];
            int ih = int(s0.dims[2]), iw = int(s0.dims[3]);
            int sh = n.strides.size() >= 2 ? int(n.strides[0]) : 1;
            int sw = n.strides.size() >= 2 ? int(n.strides[1]) : 1;
            int dh = n.dilations.size() >= 2 ? int(n.dilations[0]) : 1;
            int dw = n.dilations.size() >= 2 ? int(n.dilations[1]) : 1;
            int pt = 0, pl = 0, pb = 0, pr = 0;
            if (n.auto_pad == "SAME_UPPER" || n.auto_pad == "SAME_LOWER") {
                int oh_t = (ih + sh - 1) / sh, ow_t = (iw + sw - 1) / sw;
                int ph_t = std::max(0, (oh_t - 1) * sh + dh * (cw.kh - 1) + 1 - ih);
                int pw_t = std::max(0, (ow_t - 1) * sw + dw * (cw.kw - 1) + 1 - iw);
                if (n.auto_pad == "SAME_UPPER") { pt = ph_t / 2; pb = ph_t - pt; pl = pw_t / 2; pr = pw_t - pl; }
                else { pb = ph_t / 2; pt = ph_t - pb; pr = pw_t / 2; pl = pw_t - pr; }
            } else {
                pt = n.pads.size() >= 4 ? int(n.pads[0]) : 0;
                pl = n.pads.size() >= 4 ? int(n.pads[1]) : 0;
                pb = n.pads.size() >= 4 ? int(n.pads[2]) : pt;
                pr = n.pads.size() >= 4 ? int(n.pads[3]) : pl;
            }
            int oh = (op == "Conv") ? ((ih + pt + pb - dh * (cw.kh - 1) - 1) / sh + 1) : ((ih - 1) * sh - pt - pb + cw.kh);
            int ow = (op == "Conv") ? ((iw + pl + pr - dw * (cw.kw - 1) - 1) / sw + 1) : ((iw - 1) * sw - pl - pr + cw.kw);
            int oc4 = (cw.oc + 3) / 4;
            GLuint otex = acquire_tex(ow, oh, oc4, tex_pool_);

            bool is_dw = (op == "Conv" && cw.group == cw.oc && cw.ic == 1 && cw.group > 1);
            GLuint prog = (op == "ConvTranspose") ? ctx_->prog_tr : (is_dw ? ctx_->prog_dw : ctx_->prog_conv);
            glUseProgram(prog);
            glActiveTexture(GL_TEXTURE0); glBindTexture(GL_TEXTURE_2D_ARRAY, s0.tex);
            glUniform1i(glGetUniformLocation(prog, "uIn"), 0);
            glActiveTexture(GL_TEXTURE1); glBindTexture(GL_TEXTURE_2D, cw.w_tex);
            glUniform1i(glGetUniformLocation(prog, "uW"), 1);
            // 始终将 uBias 绑定到独立纹理单元 2，避免无 bias 时与单元 0 的 sampler2DArray uIn 冲突导致 GL_INVALID_OPERATION
            glUniform1i(glGetUniformLocation(prog, "uBias"), 2);
            if (cw.has_bias) {
                glActiveTexture(GL_TEXTURE2); glBindTexture(GL_TEXTURE_2D, cw.b_tex);
            }
            glUniform1i(glGetUniformLocation(prog, "uIh"), ih);
            glUniform1i(glGetUniformLocation(prog, "uIw"), iw);
            if (!is_dw) glUniform1i(glGetUniformLocation(prog, "uIc4"), s0.tex_c4);
            glUniform1i(glGetUniformLocation(prog, "uOc4"), oc4);
            glUniform1i(glGetUniformLocation(prog, "uKh"), cw.kh);
            glUniform1i(glGetUniformLocation(prog, "uKw"), cw.kw);
            glUniform1i(glGetUniformLocation(prog, "uSh"), sh);
            glUniform1i(glGetUniformLocation(prog, "uSw"), sw);
            glUniform1i(glGetUniformLocation(prog, "uPh"), pt);
            glUniform1i(glGetUniformLocation(prog, "uPw"), pl);
            if (op == "Conv") {
                glUniform1i(glGetUniformLocation(prog, "uDh"), dh);
                glUniform1i(glGetUniformLocation(prog, "uDw"), dw);
                glUniform1i(glGetUniformLocation(prog, "uAct"), int(n.fused_act));
            }
            glUniform1i(glGetUniformLocation(prog, "uHasBias"), cw.has_bias ? 1 : 0);

            GLint loc_base = glGetUniformLocation(prog, "uOc4Base");
            for (int base = 0; base < oc4; base += 4) {
                glUniform1i(loc_base, base);
                ctx_->draw_mrt4(otex, ow, oh, base, oc4);
            }
            slots[n.outputs[0]] = {{1, cw.oc, oh, ow}, otex, ow, oh, oc4, true, false, false, {}, {}};
        } else if (op == "MaxPool" || op == "AveragePool" || op == "GlobalAveragePool" ||
                   (op == "ReduceMean" && n.axes.size() == 2 && n.axes[0] == 2 && n.axes[1] == 3)) {
            auto& s0 = slots[n.inputs[0]];
            upload_to_gpu(s0);
            int ih = int(s0.dims[2]), iw = int(s0.dims[3]), C = int(s0.dims[1]), c4 = s0.tex_c4;
            int mode = (op == "MaxPool") ? 0 : (op == "AveragePool" ? 1 : 2);
            int kh = n.kernel_shape.size() >= 2 ? int(n.kernel_shape[0]) : 1;
            int kw = n.kernel_shape.size() >= 2 ? int(n.kernel_shape[1]) : 1;
            int sh = n.strides.size() >= 2 ? int(n.strides[0]) : 1;
            int sw = n.strides.size() >= 2 ? int(n.strides[1]) : 1;
            int pt = 0, pl = 0, pb = 0, pr = 0;
            if (n.auto_pad == "SAME_UPPER" || n.auto_pad == "SAME_LOWER") {
                int oh_t = (ih + sh - 1) / sh, ow_t = (iw + sw - 1) / sw;
                int ph_t = std::max(0, (oh_t - 1) * sh + kh - ih);
                int pw_t = std::max(0, (ow_t - 1) * sw + kw - iw);
                if (n.auto_pad == "SAME_UPPER") { pt = ph_t / 2; pb = ph_t - pt; pl = pw_t / 2; pr = pw_t - pl; }
                else { pb = ph_t / 2; pt = ph_t - pb; pr = pw_t / 2; pl = pw_t - pr; }
            } else {
                pt = n.pads.size() >= 4 ? int(n.pads[0]) : 0;
                pl = n.pads.size() >= 4 ? int(n.pads[1]) : 0;
                pb = n.pads.size() >= 4 ? int(n.pads[2]) : pt;
                pr = n.pads.size() >= 4 ? int(n.pads[3]) : pl;
            }
            int oh = (mode == 2) ? 1 : ((ih + pt + pb - kh) / sh + 1);
            int ow = (mode == 2) ? 1 : ((iw + pl + pr - kw) / sw + 1);
            GLuint otex = acquire_tex(ow, oh, c4, tex_pool_);

            GLuint prog = ctx_->prog_pool;
            glUseProgram(prog);
            glActiveTexture(GL_TEXTURE0); glBindTexture(GL_TEXTURE_2D_ARRAY, s0.tex);
            glUniform1i(glGetUniformLocation(prog, "uIn"), 0);
            glUniform1i(glGetUniformLocation(prog, "uMode"), mode);
            glUniform1i(glGetUniformLocation(prog, "uIh"), ih);
            glUniform1i(glGetUniformLocation(prog, "uIw"), iw);
            glUniform1i(glGetUniformLocation(prog, "uC4"), c4);
            glUniform1i(glGetUniformLocation(prog, "uKh"), kh);
            glUniform1i(glGetUniformLocation(prog, "uKw"), kw);
            glUniform1i(glGetUniformLocation(prog, "uSh"), sh);
            glUniform1i(glGetUniformLocation(prog, "uSw"), sw);
            glUniform1i(glGetUniformLocation(prog, "uPh"), pt);
            glUniform1i(glGetUniformLocation(prog, "uPw"), pl);
            GLint loc_base = glGetUniformLocation(prog, "uC4Base");
            for (int base = 0; base < c4; base += 4) {
                glUniform1i(loc_base, base);
                ctx_->draw_mrt4(otex, ow, oh, base, c4);
            }
            slots[n.outputs[0]] = {{1, C, oh, ow}, otex, ow, oh, c4, true, false, false, {}, {}};
        } else if (op == "Resize") {
            auto& s0 = slots[n.inputs[0]];
            upload_to_gpu(s0);
            std::vector<int64_t> od = s0.dims;
            if (n.inputs.size() >= 4 && !n.inputs[3].empty() && slots[n.inputs[3]].is_int_const) {
                od = slots[n.inputs[3]].host_i64;
            } else if (n.inputs.size() >= 3 && !n.inputs[2].empty() && model_.initializers.count(n.inputs[2])) {
                const auto& sc = model_.initializers[n.inputs[2]].f32;
                for (size_t k = 0; k < 4 && k < sc.size(); ++k) od[k] = static_cast<int64_t>(std::floor(s0.dims[k] * sc[k]));
            }
            int oh = int(od[2]), ow = int(od[3]), c4 = s0.tex_c4;
            GLuint otex = acquire_tex(ow, oh, c4, tex_pool_);
            GLuint prog = ctx_->prog_resize;
            glUseProgram(prog);
            glActiveTexture(GL_TEXTURE0); glBindTexture(GL_TEXTURE_2D_ARRAY, s0.tex);
            glUniform1i(glGetUniformLocation(prog, "uIn"), 0);
            glUniform1i(glGetUniformLocation(prog, "uIh"), int(s0.dims[2]));
            glUniform1i(glGetUniformLocation(prog, "uIw"), int(s0.dims[3]));
            glUniform1i(glGetUniformLocation(prog, "uOh"), oh);
            glUniform1i(glGetUniformLocation(prog, "uOw"), ow);
            glUniform1i(glGetUniformLocation(prog, "uC4"), c4);
            glUniform1i(glGetUniformLocation(prog, "uMode"), (n.mode == "linear") ? 1 : 0);
            glUniform1i(glGetUniformLocation(prog, "uCoordMode"), (n.coord_mode == "half_pixel") ? 1 : 0);
            GLint loc_base = glGetUniformLocation(prog, "uC4Base");
            for (int base = 0; base < c4; base += 4) {
                glUniform1i(loc_base, base);
                ctx_->draw_mrt4(otex, ow, oh, base, c4);
            }
            slots[n.outputs[0]] = {od, otex, ow, oh, c4, true, false, false, {}, {}};
        } else if (op == "Concat" && is_4d_b1(slots[n.inputs[0]].dims) &&
                   (n.axis == 1 || n.axis == -3) &&
                   std::all_of(n.inputs.begin(), n.inputs.end(), [&](const std::string& nm) {
                       return is_4d_b1(slots[nm].dims) && (slots[nm].dims[1] % 4 == 0);
                   })) {
            // 4 通道对齐的 Concat 直接走 GLES MRT4 纹理层拷贝
            int H = int(slots[n.inputs[0]].dims[2]), W = int(slots[n.inputs[0]].dims[3]);
            int total_c = 0;
            for (const auto& nm : n.inputs) total_c += int(slots[nm].dims[1]);
            int oc4 = total_c / 4;
            GLuint otex = acquire_tex(W, H, oc4, tex_pool_);
            GLuint prog = ctx_->prog_copy;
            glUseProgram(prog);
            int dst_c4 = 0;
            for (const auto& nm : n.inputs) {
                auto& sk = slots[nm];
                upload_to_gpu(sk);
                glActiveTexture(GL_TEXTURE0); glBindTexture(GL_TEXTURE_2D_ARRAY, sk.tex);
                glUniform1i(glGetUniformLocation(prog, "uIn"), 0);
                glUniform1i(glGetUniformLocation(prog, "uMaxC4"), sk.tex_c4);
                GLint loc_off = glGetUniformLocation(prog, "uInC4Off");
                for (int base = 0; base < sk.tex_c4; base += 4) {
                    glUniform1i(loc_off, base);
                    ctx_->draw_mrt4(otex, W, H, dst_c4 + base, dst_c4 + sk.tex_c4);
                }
                dst_c4 += sk.tex_c4;
            }
            slots[n.outputs[0]] = {{1, total_c, H, W}, otex, W, H, oc4, true, false, false, {}, {}};
        } else if (op == "Split" && is_4d_b1(slots[n.inputs[0]].dims) && (n.axis == 1 || n.axis == -3)) {
            auto& s0 = slots[n.inputs[0]];
            std::vector<int64_t> sp;
            if (n.inputs.size() >= 2 && slots[n.inputs[1]].is_int_const) sp = slots[n.inputs[1]].host_i64;
            else sp.assign(n.outputs.size(), s0.dims[1] / int64_t(n.outputs.size()));
            bool aligned4 = std::all_of(sp.begin(), sp.end(), [](int64_t v) { return (v % 4) == 0; });
            if (aligned4) {
                upload_to_gpu(s0);
                int H = int(s0.dims[2]), W = int(s0.dims[3]);
                GLuint prog = ctx_->prog_copy;
                glUseProgram(prog);
                glActiveTexture(GL_TEXTURE0); glBindTexture(GL_TEXTURE_2D_ARRAY, s0.tex);
                glUniform1i(glGetUniformLocation(prog, "uIn"), 0);
                glUniform1i(glGetUniformLocation(prog, "uMaxC4"), s0.tex_c4);
                GLint loc_off = glGetUniformLocation(prog, "uInC4Off");
                int src_c4 = 0;
                for (size_t k = 0; k < n.outputs.size(); ++k) {
                    int c4 = int(sp[k]) / 4;
                    GLuint otex = acquire_tex(W, H, c4, tex_pool_);
                    for (int base = 0; base < c4; base += 4) {
                        glUniform1i(loc_off, src_c4 + base);
                        ctx_->draw_mrt4(otex, W, H, base, c4);
                    }
                    slots[n.outputs[k]] = {{1, sp[k], H, W}, otex, W, H, c4, true, false, false, {}, {}};
                    src_c4 += c4;
                }
            } else {
                download_to_host(s0);
                size_t hw = size_t(s0.dims[2]) * s0.dims[3];
                size_t off = 0;
                for (size_t k = 0; k < n.outputs.size(); ++k) {
                    TexSlot ts; ts.dims = {1, sp[k], s0.dims[2], s0.dims[3]};
                    size_t cnt = size_t(sp[k]) * hw;
                    ts.host_f32.assign(s0.host_f32.begin() + off, s0.host_f32.begin() + off + cnt);
                    slots[n.outputs[k]] = std::move(ts);
                    off += cnt;
                }
            }
        } else if ((op == "Add" || op == "Sub" || op == "Mul" || op == "Div" || op == "Pow" ||
                    op == "Relu" || op == "Sigmoid" || op == "HardSigmoid" || op == "Clip" ||
                    op == "Erf" || op == "Sqrt") &&
                   is_4d_b1(slots[n.inputs[0]].dims) &&
                   (n.inputs.size() < 2 || op == "Clip" ||
                    slots[n.inputs[1]].dims.empty() ||
                    (is_4d_b1(slots[n.inputs[1]].dims) &&
                     (slots[n.inputs[1]].dims[1] == 1 || slots[n.inputs[1]].dims[1] == slots[n.inputs[0]].dims[1])))) {
            int eop = (op=="Add")?0:(op=="Sub")?1:(op=="Mul")?2:(op=="Div")?3:(op=="Pow")?4:
                      (op=="Relu")?10:(op=="Sigmoid")?11:(op=="HardSigmoid")?12:(op=="Clip")?13:(op=="Erf")?14:15;
            auto& sa = slots[n.inputs[0]];
            upload_to_gpu(sa);
            std::vector<int64_t> od = sa.dims;
            TexSlot* sb_ptr = &sa;
            if (eop < 10) {
                sb_ptr = &slots[n.inputs[1]];
                od = gl_bcast_shape(sa.dims, sb_ptr->dims);
                upload_to_gpu(*sb_ptr);
            }
            int oh = int(od[2]), ow = int(od[3]), oc = int(od[1]), oc4 = (oc + 3) / 4;
            GLuint otex = acquire_tex(ow, oh, oc4, tex_pool_);
            GLuint prog = ctx_->prog_elem;
            glUseProgram(prog);
            glActiveTexture(GL_TEXTURE0); glBindTexture(GL_TEXTURE_2D_ARRAY, sa.tex);
            glUniform1i(glGetUniformLocation(prog, "uA"), 0);
            glActiveTexture(GL_TEXTURE1); glBindTexture(GL_TEXTURE_2D_ARRAY, sb_ptr->tex);
            glUniform1i(glGetUniformLocation(prog, "uB"), 1);
            glUniform1i(glGetUniformLocation(prog, "uOp"), eop);
            glUniform1i(glGetUniformLocation(prog, "uC4"), oc4);
            glUniform1i(glGetUniformLocation(prog, "uAh"), sa.tex_h);
            glUniform1i(glGetUniformLocation(prog, "uAw"), sa.tex_w);
            glUniform1i(glGetUniformLocation(prog, "uAc4"), sa.tex_c4);
            glUniform1i(glGetUniformLocation(prog, "uAc1"), (sa.dims.size() < 2 || sa.dims[1] == 1) ? 1 : 0);
            glUniform1i(glGetUniformLocation(prog, "uBh"), sb_ptr->tex_h);
            glUniform1i(glGetUniformLocation(prog, "uBw"), sb_ptr->tex_w);
            glUniform1i(glGetUniformLocation(prog, "uBc4"), sb_ptr->tex_c4);
            glUniform1i(glGetUniformLocation(prog, "uBc1"), (sb_ptr->dims.size() < 2 || sb_ptr->dims[1] == 1) ? 1 : 0);
            float p0 = n.alpha, p1 = n.beta;
            if (op == "Clip") {
                p0 = -3.4e38f; p1 = 3.4e38f;
                if (n.inputs.size() >= 2 && model_.initializers.count(n.inputs[1])) p0 = model_.initializers[n.inputs[1]].f32[0];
                if (n.inputs.size() >= 3 && model_.initializers.count(n.inputs[2])) p1 = model_.initializers[n.inputs[2]].f32[0];
            }
            glUniform1f(glGetUniformLocation(prog, "uP0"), p0);
            glUniform1f(glGetUniformLocation(prog, "uP1"), p1);
            GLint loc_base = glGetUniformLocation(prog, "uC4Base");
            for (int base = 0; base < oc4; base += 4) {
                glUniform1i(loc_base, base);
                ctx_->draw_mrt4(otex, ow, oh, base, oc4);
            }
            slots[n.outputs[0]] = {od, otex, ow, oh, oc4, true, false, false, {}, {}};
        } else {
            // 极少量非 4D / 尾部标量或注意力小算子在主机端精确 FP32 执行（总占比 < 1% FLOPs）
            if (op == "Shape") {
                const auto& s0 = slots[n.inputs[0]];
                TexSlot ts; ts.dims = {int64_t(s0.dims.size())}; ts.is_int_const = true; ts.host_i64 = s0.dims;
                slots[n.outputs[0]] = std::move(ts);
            } else if (op == "Reshape") {
                auto& s0 = slots[n.inputs[0]]; download_to_host(s0);
                const auto& s1 = slots[n.inputs[1]];
                size_t total = gl_numel(s0.dims);
                std::vector<int64_t> od = s1.host_i64;
                int neg = -1; size_t known = 1;
                for (size_t k = 0; k < od.size(); ++k) {
                    if (od[k] == 0 && k < s0.dims.size()) od[k] = s0.dims[k];
                    if (od[k] == -1) neg = int(k); else known *= size_t(od[k]);
                }
                if (neg >= 0) od[neg] = int64_t(total / known);
                TexSlot ts = s0; ts.dims = od; ts.tex = 0; ts.on_gpu = false; ts.is_const = false;
                slots[n.outputs[0]] = std::move(ts);
            } else if (op == "Squeeze" || op == "Unsqueeze" || op == "Cast") {
                auto& s0 = slots[n.inputs[0]]; download_to_host(s0);
                TexSlot ts = s0; ts.tex = 0; ts.on_gpu = false; ts.is_const = false;
                if (op != "Cast") {
                    std::vector<int64_t> axes = n.axes;
                    if (axes.empty() && n.inputs.size() >= 2 && slots[n.inputs[1]].is_int_const) axes = slots[n.inputs[1]].host_i64;
                    if (op == "Squeeze") {
                        if (axes.empty()) ts.dims.erase(std::remove(ts.dims.begin(), ts.dims.end(), 1), ts.dims.end());
                        else {
                            for (auto& a : axes) if (a < 0) a += int64_t(ts.dims.size());
                            std::sort(axes.rbegin(), axes.rend());
                            for (auto a : axes) ts.dims.erase(ts.dims.begin() + a);
                        }
                    } else {
                        int64_t nr = int64_t(ts.dims.size() + axes.size());
                        for (auto& a : axes) if (a < 0) a += nr;
                        std::sort(axes.begin(), axes.end());
                        for (auto a : axes) ts.dims.insert(ts.dims.begin() + a, 1);
                    }
                }
                slots[n.outputs[0]] = std::move(ts);
            } else if (op == "Transpose") {
                auto& s0 = slots[n.inputs[0]]; download_to_host(s0);
                size_t r = s0.dims.size();
                std::vector<int64_t> od(r);
                for (size_t k = 0; k < r; ++k) od[k] = s0.dims[n.perm[k]];
                std::vector<size_t> is(r, 1), os(r, 1);
                for (int k = int(r) - 2; k >= 0; --k) { is[k] = is[k+1] * s0.dims[k+1]; os[k] = os[k+1] * od[k+1]; }
                size_t total = gl_numel(od);
                TexSlot ts; ts.dims = od; ts.host_f32.resize(total);
                for (size_t idx = 0; idx < total; ++idx) {
                    size_t rem = idx, src = 0;
                    for (size_t k = 0; k < r; ++k) { size_t c = rem / os[k]; rem %= os[k]; src += c * is[n.perm[k]]; }
                    ts.host_f32[idx] = s0.host_f32[src];
                }
                slots[n.outputs[0]] = std::move(ts);
            } else if (op == "MatMul") {
                auto& sa = slots[n.inputs[0]]; download_to_host(sa);
                auto& sb = slots[n.inputs[1]]; download_to_host(sb);
                int M = int(sa.dims[sa.dims.size()-2]), K = int(sa.dims[sa.dims.size()-1]), N = int(sb.dims[sb.dims.size()-1]);
                std::vector<int64_t> ba(sa.dims.begin(), sa.dims.end()-2), bb(sb.dims.begin(), sb.dims.end()-2);
                auto od = gl_bcast_shape(ba, bb); od.push_back(M); od.push_back(N);
                int Ba = int(gl_numel(sa.dims) / (size_t(M)*K)), Bb = int(gl_numel(sb.dims) / (size_t(K)*N));
                int Bt = int(gl_numel(od) / (size_t(M)*N));
                TexSlot ts; ts.dims = od; ts.host_f32.assign(gl_numel(od), 0.0f);
                for (int b = 0; b < Bt; ++b) {
                    const float* A = sa.host_f32.data() + size_t(b % Ba) * M * K;
                    const float* B = sb.host_f32.data() + size_t(b % Bb) * K * N;
                    float* C = ts.host_f32.data() + size_t(b) * M * N;
                    for (int m = 0; m < M; ++m)
                        for (int k = 0; k < K; ++k) {
                            float av = A[m * K + k];
                            const float* bp = B + k * N;
                            float* cp = C + m * N;
                            for (int j = 0; j < N; ++j) cp[j] += av * bp[j];
                        }
                }
                slots[n.outputs[0]] = std::move(ts);
            } else if (op == "Softmax" || op == "ReduceMean") {
                auto& s0 = slots[n.inputs[0]]; download_to_host(s0);
                int64_t ax = (op == "Softmax") ? n.axis : (n.axes.empty() ? -1 : n.axes[0]);
                if (ax < 0) ax += int64_t(s0.dims.size());
                size_t outer = 1, inner = 1, axis_len = size_t(s0.dims[ax]);
                for (int64_t k = 0; k < ax; ++k) outer *= size_t(s0.dims[k]);
                for (size_t k = size_t(ax + 1); k < s0.dims.size(); ++k) inner *= size_t(s0.dims[k]);
                TexSlot ts; ts.dims = s0.dims;
                if (op == "ReduceMean") { if (n.keepdims) ts.dims[ax] = 1; else ts.dims.erase(ts.dims.begin() + ax); }
                ts.host_f32.resize(gl_numel(ts.dims));
                for (size_t o = 0; o < outer; ++o) {
                    for (size_t in_i = 0; in_i < inner; ++in_i) {
                        size_t base = o * axis_len * inner + in_i;
                        if (op == "ReduceMean") {
                            float s = 0; for (size_t a = 0; a < axis_len; ++a) s += s0.host_f32[base + a * inner];
                            ts.host_f32[o * inner + in_i] = s / float(axis_len);
                        } else {
                            float mv = -1e30f; for (size_t a = 0; a < axis_len; ++a) mv = std::max(mv, s0.host_f32[base + a * inner]);
                            float s = 0; for (size_t a = 0; a < axis_len; ++a) s += std::exp(s0.host_f32[base + a * inner] - mv);
                            for (size_t a = 0; a < axis_len; ++a) ts.host_f32[base + a * inner] = std::exp(s0.host_f32[base + a * inner] - mv) / s;
                        }
                    }
                }
                slots[n.outputs[0]] = std::move(ts);
            } else if (op == "Split") {
                auto& s0 = slots[n.inputs[0]]; download_to_host(s0);
                int64_t ax = n.axis < 0 ? (n.axis + int64_t(s0.dims.size())) : n.axis;
                std::vector<int64_t> sp;
                if (n.inputs.size() >= 2 && slots[n.inputs[1]].is_int_const) sp = slots[n.inputs[1]].host_i64;
                else sp.assign(n.outputs.size(), s0.dims[ax] / int64_t(n.outputs.size()));
                size_t outer = 1, inner = 1;
                for (int64_t k = 0; k < ax; ++k) outer *= size_t(s0.dims[k]);
                for (size_t k = size_t(ax + 1); k < s0.dims.size(); ++k) inner *= size_t(s0.dims[k]);
                size_t off_a = 0;
                for (size_t k = 0; k < n.outputs.size(); ++k) {
                    TexSlot ts; ts.dims = s0.dims; ts.dims[ax] = sp[k];
                    ts.host_f32.resize(gl_numel(ts.dims));
                    for (size_t o = 0; o < outer; ++o) {
                        std::memcpy(ts.host_f32.data() + o * size_t(sp[k]) * inner,
                                    s0.host_f32.data() + (o * size_t(s0.dims[ax]) + off_a) * inner,
                                    size_t(sp[k]) * inner * 4);
                    }
                    slots[n.outputs[k]] = std::move(ts);
                    off_a += size_t(sp[k]);
                }
            } else if (op == "Concat") {
                int64_t ax = n.axis < 0 ? (n.axis + int64_t(slots[n.inputs[0]].dims.size())) : n.axis;
                std::vector<int64_t> od = slots[n.inputs[0]].dims; od[ax] = 0;
                bool all_int = true;
                for (const auto& nm : n.inputs) {
                    download_to_host(slots[nm]);
                    od[ax] += slots[nm].dims[ax];
                    if (!slots[nm].is_int_const) all_int = false;
                }
                TexSlot ts; ts.dims = od;
                if (all_int && od.size() == 1) {
                    ts.is_int_const = true;
                    for (const auto& nm : n.inputs) ts.host_i64.insert(ts.host_i64.end(), slots[nm].host_i64.begin(), slots[nm].host_i64.end());
                } else {
                    ts.host_f32.resize(gl_numel(od));
                    size_t outer = 1, inner = 1;
                    for (int64_t k = 0; k < ax; ++k) outer *= size_t(od[k]);
                    for (size_t k = size_t(ax + 1); k < od.size(); ++k) inner *= size_t(od[k]);
                    size_t off_a = 0;
                    for (const auto& nm : n.inputs) {
                        const auto& sk = slots[nm];
                        size_t len = size_t(sk.dims[ax]);
                        for (size_t o = 0; o < outer; ++o) {
                            std::memcpy(ts.host_f32.data() + (o * size_t(od[ax]) + off_a) * inner,
                                        sk.host_f32.data() + o * len * inner, len * inner * 4);
                        }
                        off_a += len;
                    }
                }
                slots[n.outputs[0]] = std::move(ts);
            } else if (op == "Slice") {
                auto& s0 = slots[n.inputs[0]]; download_to_host(s0);
                const auto& st = slots[n.inputs[1]]; const auto& en = slots[n.inputs[2]];
                const auto* ax_s = (n.inputs.size() >= 4 && !n.inputs[3].empty()) ? &slots[n.inputs[3]] : nullptr;
                int64_t ax = (ax_s && ax_s->is_int_const) ? ax_s->host_i64[0] : 0;
                if (ax < 0) ax += int64_t(s0.dims.size());
                int64_t dim = s0.dims[ax];
                int64_t b = st.host_i64[0]; if (b < 0) b += dim; b = std::clamp<int64_t>(b, 0, dim);
                int64_t e = en.host_i64[0]; if (e < 0) e += dim; e = std::clamp<int64_t>(e, 0, dim);
                TexSlot ts; ts.dims = s0.dims; ts.dims[ax] = std::max<int64_t>(0, e - b);
                if (s0.is_int_const && ts.dims.size() == 1) {
                    ts.is_int_const = true;
                    ts.host_i64.assign(s0.host_i64.begin() + b, s0.host_i64.begin() + e);
                } else {
                    ts.host_f32.resize(gl_numel(ts.dims));
                    size_t outer = 1, inner = 1;
                    for (int64_t k = 0; k < ax; ++k) outer *= size_t(s0.dims[k]);
                    for (size_t k = size_t(ax + 1); k < s0.dims.size(); ++k) inner *= size_t(s0.dims[k]);
                    for (size_t o = 0; o < outer; ++o) {
                        std::memcpy(ts.host_f32.data() + o * size_t(e - b) * inner,
                                    s0.host_f32.data() + (o * size_t(dim) + size_t(b)) * inner,
                                    size_t(e - b) * inner * 4);
                    }
                }
                slots[n.outputs[0]] = std::move(ts);
            } else if (op == "Add" || op == "Sub" || op == "Mul" || op == "Div" || op == "Pow" ||
                       op == "Relu" || op == "Sigmoid" || op == "HardSigmoid" || op == "Clip" ||
                       op == "Erf" || op == "Sqrt") {
                auto& sa = slots[n.inputs[0]]; download_to_host(sa);
                if (n.inputs.size() >= 2 && op != "Clip") download_to_host(slots[n.inputs[1]]);
                if (n.inputs.size() >= 2 && op != "Clip" && sa.is_int_const && slots[n.inputs[1]].is_int_const) {
                    auto od = gl_bcast_shape(sa.dims, slots[n.inputs[1]].dims);
                    TexSlot ts; ts.dims = od; ts.is_int_const = true;
                    size_t cnt = gl_numel(od); ts.host_i64.resize(cnt);
                    for (size_t k = 0; k < cnt; ++k) {
                        int64_t va = sa.host_i64[k % sa.host_i64.size()];
                        int64_t vb = slots[n.inputs[1]].host_i64[k % slots[n.inputs[1]].host_i64.size()];
                        ts.host_i64[k] = (op=="Add")?(va+vb):(op=="Sub")?(va-vb):(op=="Mul")?(va*vb):(vb?va/vb:0);
                    }
                    slots[n.outputs[0]] = std::move(ts);
                } else if (op == "Relu" || op == "Sigmoid" || op == "HardSigmoid" || op == "Clip" || op == "Erf" || op == "Sqrt") {
                    TexSlot ts; ts.dims = sa.dims; ts.host_f32.resize(sa.host_f32.size());
                    for (size_t k = 0; k < sa.host_f32.size(); ++k) {
                        float x = sa.host_f32[k];
                        if (op == "Relu") ts.host_f32[k] = std::max(x, 0.0f);
                        else if (op == "Sigmoid") ts.host_f32[k] = 1.0f / (1.0f + std::exp(-x));
                        else if (op == "HardSigmoid") ts.host_f32[k] = std::clamp(x * n.alpha + n.beta, 0.0f, 1.0f);
                        else if (op == "Erf") ts.host_f32[k] = std::erf(x);
                        else if (op == "Sqrt") ts.host_f32[k] = std::sqrt(std::max(x, 0.0f));
                        else ts.host_f32[k] = x;
                    }
                    slots[n.outputs[0]] = std::move(ts);
                } else {
                    const auto& sb = slots[n.inputs[1]];
                    auto od = gl_bcast_shape(sa.dims, sb.dims);
                    size_t r = od.size();
                    std::vector<size_t> as(r, 0), bs(r, 0), os(r, 1);
                    for (int k = int(r) - 2; k >= 0; --k) os[k] = os[k+1] * od[k+1];
                    auto fill_s = [&](const std::vector<int64_t>& d, std::vector<size_t>& st) {
                        size_t cur = 1;
                        for (int k = int(r) - 1; k >= 0; --k) {
                            int idx = k - int(r - d.size());
                            int64_t dv = (idx >= 0) ? d[idx] : 1;
                            st[k] = (dv == 1 && od[k] > 1) ? 0 : cur;
                            cur *= size_t(dv);
                        }
                    };
                    fill_s(sa.dims, as); fill_s(sb.dims, bs);
                    size_t total = gl_numel(od);
                    TexSlot ts; ts.dims = od; ts.host_f32.resize(total);
                    for (size_t idx = 0; idx < total; ++idx) {
                        size_t rem = idx, ia = 0, ib = 0;
                        for (size_t k = 0; k < r; ++k) { size_t c = rem / os[k]; rem %= os[k]; ia += c * as[k]; ib += c * bs[k]; }
                        float va = sa.host_f32[ia], vb = sb.host_f32[ib];
                        ts.host_f32[idx] = (op=="Add")?(va+vb):(op=="Sub")?(va-vb):(op=="Mul")?(va*vb):(op=="Div")?(va/vb):std::pow(va,vb);
                    }
                    slots[n.outputs[0]] = std::move(ts);
                }
            } else {
                fprintf(stderr, "[vision_gles] unsupported op: %s\n", op.c_str());
                return false;
            }
        }
        release_dead(i);
    }

    auto& out_s = slots[out_name];
    download_to_host(out_s);
    glFinish();
    output_dims = out_s.dims;
    output_data = std::move(out_s.host_f32);
    auto t1 = std::chrono::steady_clock::now();
    if (gpu_ms) *gpu_ms = std::chrono::duration<double, std::milli>(t1 - t0).count();
    return true;
}

#else
VisionGlesContext::~VisionGlesContext() {}
bool VisionGlesContext::init(bool) { return false; }
void VisionGlesContext::destroy() {}
VisionGlesSession::~VisionGlesSession() {}
bool VisionGlesSession::load(VisionGlesContext*, const std::string&) { return false; }
void VisionGlesSession::destroy() {}
bool VisionGlesSession::run(const float*, const std::vector<int64_t>&, std::vector<float>&, std::vector<int64_t>&, double*) { return false; }
#endif
