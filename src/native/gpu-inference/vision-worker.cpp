#define STB_IMAGE_IMPLEMENTATION
#include "stb_image.h"
#include "vision_vk_runtime.h"
#include "vision_gles_runtime.h"
#include <nlohmann/json.hpp>

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <dlfcn.h>
#include <fstream>
#include <iostream>
#include <memory>
#include <string>
#include <unordered_map>
#include <vector>

using json = nlohmann::json;

namespace {

struct RgbImage {
    int width = 0;
    int height = 0;
    std::vector<uint8_t> rgb; // [H * W * 3] RGB8
};

// 解码 PNG / JPEG（stb_image）与 WebP（系统 libwebp.so.7），零外部推理框架依赖
bool decode_image_file(const std::string& path, RgbImage& out, std::string& err) {
    std::ifstream f(path, std::ios::binary);
    if (!f) { err = "无法读取图片文件"; return false; }
    std::vector<uint8_t> bytes((std::istreambuf_iterator<char>(f)), {});
    if (bytes.size() < 12) { err = "图片文件过小或损坏"; return false; }

    if (std::memcmp(bytes.data(), "RIFF", 4) == 0 && std::memcmp(bytes.data() + 8, "WEBP", 4) == 0) {
        auto close_lib = [](void* h) { if (h) dlclose(h); };
        std::unique_ptr<void, decltype(close_lib)> lib(dlopen("libwebp.so.7", RTLD_NOW | RTLD_LOCAL), close_lib);
        if (!lib) { err = "WebP 解码库不可用"; return false; }
        using GetInfo = int (*)(const uint8_t*, size_t, int*, int*);
        using DecodeRgb = uint8_t* (*)(const uint8_t*, size_t, int*, int*);
        using FreeFn = void (*)(void*);
        auto info = reinterpret_cast<GetInfo>(dlsym(lib.get(), "WebPGetInfo"));
        auto dec = reinterpret_cast<DecodeRgb>(dlsym(lib.get(), "WebPDecodeRGB"));
        auto free_fn = reinterpret_cast<FreeFn>(dlsym(lib.get(), "WebPFree"));
        if (!info || !dec || !free_fn) { err = "WebP 解码接口不可用"; return false; }
        int w = 0, h = 0;
        if (!info(bytes.data(), bytes.size(), &w, &h) || w <= 0 || h <= 0 || int64_t(w) * h > 32000000LL) {
            err = "WebP 图片尺寸无效"; return false;
        }
        std::unique_ptr<uint8_t, FreeFn> rgb(dec(bytes.data(), bytes.size(), &w, &h), free_fn);
        if (!rgb) { err = "WebP 图片解码失败"; return false; }
        out.width = w; out.height = h;
        out.rgb.assign(rgb.get(), rgb.get() + size_t(w) * h * 3);
        return true;
    }

    int w = 0, h = 0, ch = 0;
    uint8_t* pixels = stbi_load_from_memory(bytes.data(), static_cast<int>(bytes.size()), &w, &h, &ch, 3);
    if (!pixels || w <= 0 || h <= 0 || int64_t(w) * h > 32000000LL) {
        if (pixels) stbi_image_free(pixels);
        err = "图片解码失败或尺寸超限";
        return false;
    }
    out.width = w; out.height = h;
    out.rgb.assign(pixels, pixels + size_t(w) * h * 3);
    stbi_image_free(pixels);
    return true;
}

struct LetterboxInfo {
    int src_w = 0, src_h = 0;
    float scale = 1.0f;
    int resized_w = 0, resized_h = 0;
    float pad_left = 0.0f, pad_top = 0.0f;
};

// 与 Android YoloPreprocessor.kt 完全一致的 640x640 letterbox RGB NCHW 预处理
void yolo_preprocess(const RgbImage& img, std::vector<float>& nchw, LetterboxInfo& lb) {
    constexpr int S = 640;
    constexpr float PAD = 114.0f / 255.0f;
    lb.src_w = img.width;
    lb.src_h = img.height;
    lb.scale = std::min(float(S) / float(img.width), float(S) / float(img.height));
    lb.resized_w = std::clamp(static_cast<int>(std::round(img.width * lb.scale)), 1, S);
    lb.resized_h = std::clamp(static_cast<int>(std::round(img.height * lb.scale)), 1, S);
    lb.pad_left = float(S - lb.resized_w) * 0.5f;
    lb.pad_top  = float(S - lb.resized_h) * 0.5f;

    nchw.assign(size_t(3) * S * S, PAD);
    const int pl = static_cast<int>(lb.pad_left);
    const int pt = static_cast<int>(lb.pad_top);
    const size_t plane = size_t(S) * S;

    for (int y = 0; y < lb.resized_h; ++y) {
        float sy = (float(y) + 0.5f) * float(img.height) / float(lb.resized_h) - 0.5f;
        int y0 = static_cast<int>(std::floor(sy));
        float fy = sy - float(y0);
        int cy0 = std::clamp(y0, 0, img.height - 1);
        int cy1 = std::clamp(y0 + 1, 0, img.height - 1);
        int dy = pt + y;
        for (int x = 0; x < lb.resized_w; ++x) {
            float sx = (float(x) + 0.5f) * float(img.width) / float(lb.resized_w) - 0.5f;
            int x0 = static_cast<int>(std::floor(sx));
            float fx = sx - float(x0);
            int cx0 = std::clamp(x0, 0, img.width - 1);
            int cx1 = std::clamp(x0 + 1, 0, img.width - 1);
            const uint8_t* p00 = img.rgb.data() + (size_t(cy0) * img.width + cx0) * 3;
            const uint8_t* p10 = img.rgb.data() + (size_t(cy0) * img.width + cx1) * 3;
            const uint8_t* p01 = img.rgb.data() + (size_t(cy1) * img.width + cx0) * 3;
            const uint8_t* p11 = img.rgb.data() + (size_t(cy1) * img.width + cx1) * 3;
            float w00 = (1.0f - fx) * (1.0f - fy);
            float w10 = fx * (1.0f - fy);
            float w01 = (1.0f - fx) * fy;
            float w11 = fx * fy;
            size_t dst = size_t(dy) * S + size_t(pl + x);
            for (int c = 0; c < 3; ++c) {
                float v = w00 * p00[c] + w10 * p10[c] + w01 * p01[c] + w11 * p11[c];
                nchw[size_t(c) * plane + dst] = v * (1.0f / 255.0f);
            }
        }
    }
}

struct YoloDet {
    int class_id = 0;
    float conf = 0.0f;
    float left = 0.0f, top = 0.0f, right = 0.0f, bottom = 0.0f;
};

float calc_iou(const YoloDet& a, const YoloDet& b) {
    float iw = std::max(0.0f, std::min(a.right, b.right) - std::max(a.left, b.left));
    float ih = std::max(0.0f, std::min(a.bottom, b.bottom) - std::max(a.top, b.top));
    float inter = iw * ih;
    float area_a = (a.right - a.left) * (a.bottom - a.top);
    float area_b = (b.right - b.left) * (b.bottom - b.top);
    return inter / std::max(area_a + area_b - inter, 1e-4f);
}

// 与 Android YoloPostprocessor.kt 完全一致的解码与分类别 NMS
std::vector<YoloDet> yolo_postprocess(const std::vector<int64_t>& shape, const std::vector<float>& vals,
                                      const LetterboxInfo& lb, float conf_thresh, float iou_thresh) {
    if (shape.size() != 3 || shape[0] != 1) return {};
    int d1 = static_cast<int>(shape[1]), d2 = static_cast<int>(shape[2]);
    bool feat_first = (d1 >= 5 && d1 <= 256 && (d2 < 5 || d1 < d2));
    int fcnt = feat_first ? d1 : d2;
    int ccnt = feat_first ? d2 : d1;
    auto at = [&](int f, int c) { return feat_first ? vals[size_t(f) * ccnt + c] : vals[size_t(c) * fcnt + f]; };

    std::vector<YoloDet> cands;
    for (int c = 0; c < ccnt; ++c) {
        int best_cls = -1;
        float best_sc = 0.0f;
        for (int f = 4; f < fcnt; ++f) {
            float sc = std::clamp(at(f, c), 0.0f, 1.0f);
            if (sc > best_sc) { best_sc = sc; best_cls = f - 4; }
        }
        if (best_cls < 0 || best_sc < conf_thresh) continue;
        float cx = at(0, c), cy = at(1, c), w = at(2, c), h = at(3, c);
        if (w <= 0.0f || h <= 0.0f) continue;
        float l = std::clamp((cx - w * 0.5f - lb.pad_left) / lb.scale, 0.0f, float(lb.src_w));
        float t = std::clamp((cy - h * 0.5f - lb.pad_top) / lb.scale, 0.0f, float(lb.src_h));
        float r = std::clamp((cx + w * 0.5f - lb.pad_left) / lb.scale, 0.0f, float(lb.src_w));
        float b = std::clamp((cy + h * 0.5f - lb.pad_top) / lb.scale, 0.0f, float(lb.src_h));
        if (r > l && b > t) cands.push_back({best_cls, best_sc, l, t, r, b});
    }
    std::sort(cands.begin(), cands.end(), [](const YoloDet& a, const YoloDet& b) { return a.conf > b.conf; });
    std::vector<YoloDet> out;
    std::vector<bool> suppressed(cands.size(), false);
    for (size_t i = 0; i < cands.size() && out.size() < 100; ++i) {
        if (suppressed[i]) continue;
        out.push_back(cands[i]);
        for (size_t j = i + 1; j < cands.size(); ++j) {
            if (!suppressed[j] && cands[j].class_id == cands[i].class_id &&
                calc_iou(cands[i], cands[j]) > iou_thresh) {
                suppressed[j] = true;
            }
        }
    }
    return out;
}

std::vector<std::string> load_class_names(const std::string& json_path) {
    std::vector<std::string> names;
    std::ifstream f(json_path);
    if (!f) return names;
    try {
        json j;
        f >> j;
        if (j.is_array()) {
            for (const auto& item : j) names.push_back(item.is_string() ? item.get<std::string>() : "");
        } else if (j.is_object() && j.contains("names") && j["names"].is_array()) {
            for (const auto& item : j["names"]) names.push_back(item.is_string() ? item.get<std::string>() : "");
        }
    } catch (...) {}
    return names;
}

std::vector<std::string> load_ocr_dict(const std::string& path) {
    std::vector<std::string> dict;
    std::ifstream f(path);
    if (!f) return dict;
    std::string line;
    while (std::getline(f, line)) {
        if (!line.empty() && line.back() == '\r') line.pop_back();
        dict.push_back(line);
    }
    dict.push_back(" ");
    return dict;
}

void resize_rgb_bilinear(const RgbImage& src, int dst_w, int dst_h, std::vector<uint8_t>& out_rgb) {
    out_rgb.resize(size_t(dst_w) * dst_h * 3);
    for (int y = 0; y < dst_h; ++y) {
        float sy = (float(y) + 0.5f) * float(src.height) / float(dst_h) - 0.5f;
        int y0 = static_cast<int>(std::floor(sy));
        float fy = sy - float(y0);
        int cy0 = std::clamp(y0, 0, src.height - 1);
        int cy1 = std::clamp(y0 + 1, 0, src.height - 1);
        for (int x = 0; x < dst_w; ++x) {
            float sx = (float(x) + 0.5f) * float(src.width) / float(dst_w) - 0.5f;
            int x0 = static_cast<int>(std::floor(sx));
            float fx = sx - float(x0);
            int cx0 = std::clamp(x0, 0, src.width - 1);
            int cx1 = std::clamp(x0 + 1, 0, src.width - 1);
            const uint8_t* p00 = src.rgb.data() + (size_t(cy0) * src.width + cx0) * 3;
            const uint8_t* p10 = src.rgb.data() + (size_t(cy0) * src.width + cx1) * 3;
            const uint8_t* p01 = src.rgb.data() + (size_t(cy1) * src.width + cx0) * 3;
            const uint8_t* p11 = src.rgb.data() + (size_t(cy1) * src.width + cx1) * 3;
            float w00 = (1.0f - fx) * (1.0f - fy), w10 = fx * (1.0f - fy);
            float w01 = (1.0f - fx) * fy,          w11 = fx * fy;
            uint8_t* dp = out_rgb.data() + (size_t(y) * dst_w + x) * 3;
            for (int c = 0; c < 3; ++c) {
                float v = w00 * p00[c] + w10 * p10[c] + w01 * p01[c] + w11 * p11[c];
                dp[c] = static_cast<uint8_t>(std::clamp(std::round(v), 0.0f, 255.0f));
            }
        }
    }
}

void rgb_to_ocr_nchw(const uint8_t* rgb, int w, int h, int pad_w, std::vector<float>& nchw) {
    nchw.assign(size_t(3) * h * pad_w, 0.0f);
    size_t plane = size_t(h) * pad_w;
    for (int y = 0; y < h; ++y) {
        for (int x = 0; x < w; ++x) {
            const uint8_t* p = rgb + (size_t(y) * w + x) * 3;
            size_t dst = size_t(y) * pad_w + x;
            nchw[0 * plane + dst] = float(p[0]) / 127.5f - 1.0f;
            nchw[1 * plane + dst] = float(p[1]) / 127.5f - 1.0f;
            nchw[2 * plane + dst] = float(p[2]) / 127.5f - 1.0f;
        }
    }
}

struct OcrRect { int x0, y0, x1, y1; float score; };

// 与 Android DbPostProcessor.kt 对齐的轻量 DB 后处理（2x2 形态学膨胀 + 8-连通域 + unclip_ratio=1.6）
std::vector<OcrRect> db_extract_boxes(const std::vector<float>& prob, int w, int h, int orig_w, int orig_h) {
    const float thresh = 0.3f;
    std::vector<uint8_t> bin(size_t(w) * h, 0);
    for (size_t i = 0; i < bin.size(); ++i) bin[i] = (prob[i] > thresh) ? 1 : 0;

    // 2x2 膨胀（对齐 OpenCV Imgproc.dilate(ones(2,2))，连接同行字符间 1px 弱概率缝隙）
    std::vector<uint8_t> dil(size_t(w) * h, 0);
    for (int y = 0; y < h; ++y) {
        int y1 = std::min(y + 1, h - 1);
        for (int x = 0; x < w; ++x) {
            int x1 = std::min(x + 1, w - 1);
            dil[size_t(y) * w + x] = (bin[size_t(y) * w + x] | bin[size_t(y) * w + x1] |
                                      bin[size_t(y1) * w + x] | bin[size_t(y1) * w + x1]);
        }
    }

    std::vector<uint8_t> vis(size_t(w) * h, 0);
    std::vector<OcrRect> rects;
    std::vector<int> q;
    const int dx8[8] = {1, -1, 0, 0, 1, 1, -1, -1};
    const int dy8[8] = {0, 0, 1, -1, 1, -1, 1, -1};
    for (int y = 0; y < h; ++y) {
        for (int x = 0; x < w; ++x) {
            int idx = y * w + x;
            if (vis[idx] || !dil[idx]) continue;
            q.clear();
            q.push_back(idx);
            vis[idx] = 1;
            int min_x = x, max_x = x, min_y = y, max_y = y;
            for (size_t head = 0; head < q.size(); ++head) {
                int cur = q[head];
                int cy = cur / w, cx = cur - cy * w;
                if (cx < min_x) min_x = cx;
                if (cx > max_x) max_x = cx;
                if (cy < min_y) min_y = cy;
                if (cy > max_y) max_y = cy;
                for (int d = 0; d < 8; ++d) {
                    int nx = cx + dx8[d], ny = cy + dy8[d];
                    if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
                    int ni = ny * w + nx;
                    if (!vis[ni] && dil[ni]) { vis[ni] = 1; q.push_back(ni); }
                }
            }
            int bw = max_x - min_x + 1, bh = max_y - min_y + 1;
            if (bw < 3 || bh < 3) continue;
            // 按包围盒区域内原始概率均值过滤（对齐 DbPostProcessor.scoreBox >= 0.5）
            double sum_p = 0.0;
            for (int by = min_y; by <= max_y; ++by) {
                const float* row = prob.data() + size_t(by) * w;
                for (int bx = min_x; bx <= max_x; ++bx) sum_p += row[bx];
            }
            float mean_p = static_cast<float>(sum_p / double(bw * bh));
            if (mean_p < 0.5f) continue;
            // 与 Android DbPostProcessor.expandAroundCenter 完全一致的中心 1.6x 等比外扩（保持框高宽比不变）
            float cx = 0.5f * float(min_x + max_x + 1);
            float cy = 0.5f * float(min_y + max_y + 1);
            float half_w = 0.5f * float(bw) * 1.6f;
            float half_h = 0.5f * float(bh) * 1.6f;
            float x0_m = std::clamp(cx - half_w, 0.0f, float(w - 1));
            float y0_m = std::clamp(cy - half_h, 0.0f, float(h - 1));
            float x1_m = std::clamp(cx + half_w, 0.0f, float(w - 1));
            float y1_m = std::clamp(cy + half_h, 0.0f, float(h - 1));
            float sx = float(orig_w) / float(w);
            float sy = float(orig_h) / float(h);
            int ox0 = std::clamp(static_cast<int>(std::round(x0_m * sx)), 0, orig_w - 1);
            int oy0 = std::clamp(static_cast<int>(std::round(y0_m * sy)), 0, orig_h - 1);
            int ox1 = std::clamp(static_cast<int>(std::round(x1_m * sx)), ox0 + 1, orig_w);
            int oy1 = std::clamp(static_cast<int>(std::round(y1_m * sy)), oy0 + 1, orig_h);
            if (ox1 - ox0 >= 4 && oy1 - oy0 >= 4) rects.push_back({ox0, oy0, ox1, oy1, mean_p});
        }
    }
    std::sort(rects.begin(), rects.end(), [](const OcrRect& a, const OcrRect& b) {
        if (std::abs(a.y0 - b.y0) > 12) return a.y0 < b.y0;
        return a.x0 < b.x0;
    });
    return rects;
}

void emit_json(const json& j) {
    std::cout << j.dump() << "\n" << std::flush;
}

} // namespace

int main() {
    std::ios::sync_with_stdio(false);
    std::cin.tie(nullptr);

    VisionVkContext vk_ctx;
    VisionGlesContext gl_ctx;
    bool use_gles = false;
    std::string yolo_dir;
    std::string rapidocr_dir;
    struct YoloEntry {
        std::unique_ptr<VisionVkSession> vk_sess;
        std::unique_ptr<VisionGlesSession> gl_sess;
        std::vector<std::string> classes;
    };
    std::unordered_map<std::string, YoloEntry> yolo_cache;
    std::unique_ptr<VisionVkSession> ocr_det_vk, ocr_cls_vk, ocr_rec_vk;
    std::unique_ptr<VisionGlesSession> ocr_det_gl, ocr_cls_gl, ocr_rec_gl;
    std::vector<std::string> ocr_dict;

    std::string line;
    if (!std::getline(std::cin, line)) return 0;
    try {
        json init = json::parse(line);
        yolo_dir = init.value("yoloDir", "");
        rapidocr_dir = init.value("rapidocrDir", "");
        std::string req_backend = init.value("backend", "vulkan");
        use_gles = (req_backend == "opengl-mrt4-fp16" || req_backend == "gles");
        if (use_gles) {
            if (!gl_ctx.init(true)) {
                emit_json({{"type", "fatal"}, {"error", "硬件 OpenGL ES MRT4 视觉设备不可用"}});
                return 1;
            }
            emit_json({
                {"type", "ready"},
                {"backend", gl_ctx.use_fp16() ? "opengl-mrt4-fp16" : "opengl-mrt4-fp32"},
                {"device", gl_ctx.device_name()}
            });
        } else {
            if (!vk_ctx.init()) {
                emit_json({{"type", "fatal"}, {"error", "硬件 Vulkan 视觉设备不可用"}});
                return 1;
            }
            emit_json({
                {"type", "ready"},
                {"backend", "onnx-vulkan"},
                {"device", vk_ctx.device_name()}
            });
        }
    } catch (const std::exception& e) {
        emit_json({{"type", "fatal"}, {"error", e.what()}});
        return 1;
    }

    while (std::getline(std::cin, line)) {
        if (line.empty()) continue;
        std::string req_id;
        try {
            json req = json::parse(line);
            req_id = req.value("id", "");
            std::string type = req.value("type", "");
            if (type == "yolo") {
                auto t_total0 = std::chrono::steady_clock::now();
                std::string model_id = req.value("model", "yolo11n");
                std::string image_path = req.value("imagePath", "");
                float conf = req.value("conf", 0.25f);
                float iou  = req.value("iou", 0.45f);

                double load_ms = 0.0;
                auto it = yolo_cache.find(model_id);
                if (it == yolo_cache.end()) {
                    auto tl0 = std::chrono::steady_clock::now();
                    std::string onnx_path = yolo_dir + "/" + model_id + ".onnx";
                    YoloEntry entry;
                    if (use_gles) {
                        entry.gl_sess = std::make_unique<VisionGlesSession>();
                        if (!entry.gl_sess->load(&gl_ctx, onnx_path)) throw std::runtime_error("加载 YOLO 模型失败: " + model_id);
                    } else {
                        entry.vk_sess = std::make_unique<VisionVkSession>();
                        if (!entry.vk_sess->load(&vk_ctx, onnx_path)) throw std::runtime_error("加载 YOLO 模型失败: " + model_id);
                    }
                    entry.classes = load_class_names(yolo_dir + "/" + model_id + ".classes.json");
                    load_ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - tl0).count();
                    it = yolo_cache.emplace(model_id, std::move(entry)).first;
                }

                auto tp0 = std::chrono::steady_clock::now();
                RgbImage img;
                std::string derr;
                if (!decode_image_file(image_path, img, derr)) throw std::runtime_error(derr);
                std::vector<float> nchw;
                LetterboxInfo lb;
                yolo_preprocess(img, nchw, lb);
                double pre_ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - tp0).count();

                std::vector<float> out_vals;
                std::vector<int64_t> out_dims;
                double infer_ms = 0.0;
                bool ok_run = use_gles
                    ? it->second.gl_sess->run(nchw.data(), {1, 3, 640, 640}, out_vals, out_dims, &infer_ms)
                    : it->second.vk_sess->run(nchw.data(), {1, 3, 640, 640}, out_vals, out_dims, &infer_ms);
                if (!ok_run) throw std::runtime_error("YOLO GPU 推理执行失败");

                auto tpost0 = std::chrono::steady_clock::now();
                auto dets = yolo_postprocess(out_dims, out_vals, lb, conf, iou);
                double post_ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - tpost0).count();
                double total_ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t_total0).count();

                json det_arr = json::array();
                for (const auto& d : dets) {
                    json cname = nullptr;
                    if (d.class_id >= 0 && static_cast<size_t>(d.class_id) < it->second.classes.size() &&
                        !it->second.classes[d.class_id].empty()) {
                        cname = it->second.classes[d.class_id];
                    }
                    det_arr.push_back({
                        {"classId", d.class_id},
                        {"className", cname},
                        {"confidence", d.conf},
                        {"left", d.left},
                        {"top", d.top},
                        {"right", d.right},
                        {"bottom", d.bottom}
                    });
                }

                emit_json({
                    {"type", "result"},
                    {"id", req_id},
                    {"data", {
                        {"success", true},
                        {"requestId", req_id},
                        {"kind", "yolo11n"},
                        {"model", model_id},
                        {"elapsedMs", static_cast<long long>(std::llround(total_ms))},
                        {"affinityStatus", "server-gpu"},
                        {"loadModelMs", static_cast<long long>(std::llround(load_ms))},
                        {"preprocessMs", static_cast<long long>(std::llround(pre_ms))},
                        {"inferenceMs", static_cast<long long>(std::llround(infer_ms))},
                        {"postprocessMs", static_cast<long long>(std::llround(post_ms))},
                        {"detections", det_arr}
                    }}
                });
            } else if (type == "ocr") {
                auto t_total0 = std::chrono::steady_clock::now();
                std::string image_path = req.value("imagePath", "");
                int short_side = req.value("shortSide", 0);

                if (ocr_dict.empty()) {
                    if (use_gles) {
                        auto det = std::make_unique<VisionGlesSession>();
                        auto cls = std::make_unique<VisionGlesSession>();
                        auto rec = std::make_unique<VisionGlesSession>();
                        if (!det->load(&gl_ctx, rapidocr_dir + "/PP-OCRv6_det_small.onnx") ||
                            !cls->load(&gl_ctx, rapidocr_dir + "/ch_ppocr_mobile_v2.0_cls_mobile.onnx") ||
                            !rec->load(&gl_ctx, rapidocr_dir + "/PP-OCRv6_rec_small.onnx")) {
                            throw std::runtime_error("加载 RapidOCR GLES 模型失败");
                        }
                        ocr_det_gl = std::move(det); ocr_cls_gl = std::move(cls); ocr_rec_gl = std::move(rec);
                    } else {
                        auto det = std::make_unique<VisionVkSession>();
                        auto cls = std::make_unique<VisionVkSession>();
                        auto rec = std::make_unique<VisionVkSession>();
                        if (!det->load(&vk_ctx, rapidocr_dir + "/PP-OCRv6_det_small.onnx") ||
                            !cls->load(&vk_ctx, rapidocr_dir + "/ch_ppocr_mobile_v2.0_cls_mobile.onnx") ||
                            !rec->load(&vk_ctx, rapidocr_dir + "/PP-OCRv6_rec_small.onnx")) {
                            throw std::runtime_error("加载 RapidOCR Vulkan 模型失败");
                        }
                        ocr_det_vk = std::move(det); ocr_cls_vk = std::move(cls); ocr_rec_vk = std::move(rec);
                    }
                    ocr_dict = load_ocr_dict(rapidocr_dir + "/ppocrv6_dict.txt");
                    if (ocr_dict.empty()) throw std::runtime_error("加载 RapidOCR 字典失败");
                }

                RgbImage img;
                std::string derr;
                if (!decode_image_file(image_path, img, derr)) throw std::runtime_error(derr);

                // 1. 对齐 Android OcrImageScale + RapidOcrEngine.detectorScale 计算 32 对齐检测尺寸
                float scale = 1.0f;
                int smin = std::min(img.width, img.height);
                if (short_side > 0) {
                    if (smin > short_side) scale = float(short_side) / float(smin);
                } else {
                    // 自动模式：仅短边 < 736 时放大到 736，大图保持原分辨率做 32 对齐，避免压小导致边缘裁字
                    if (smin < 736) scale = 736.0f / float(smin);
                }
                int det_w = std::max(32, static_cast<int>(std::round(img.width * scale / 32.0f)) * 32);
                int det_h = std::max(32, static_cast<int>(std::round(img.height * scale / 32.0f)) * 32);

                std::vector<uint8_t> det_rgb;
                resize_rgb_bilinear(img, det_w, det_h, det_rgb);
                std::vector<float> det_in, det_out;
                std::vector<int64_t> det_odims;
                rgb_to_ocr_nchw(det_rgb.data(), det_w, det_h, det_w, det_in);
                bool det_ok = use_gles
                    ? ocr_det_gl->run(det_in.data(), {1, 3, det_h, det_w}, det_out, det_odims)
                    : ocr_det_vk->run(det_in.data(), {1, 3, det_h, det_w}, det_out, det_odims);
                if (!det_ok) throw std::runtime_error("RapidOCR 检测推理失败");

                auto rects = db_extract_boxes(det_out, det_w, det_h, img.width, img.height);
                json boxes_json = json::array();
                std::string full_text;

                for (const auto& r : rects) {
                    int cw = r.x1 - r.x0, ch = r.y1 - r.y0;
                    RgbImage crop{cw, ch, std::vector<uint8_t>(size_t(cw) * ch * 3)};
                    for (int y = 0; y < ch; ++y) {
                        std::memcpy(crop.rgb.data() + size_t(y) * cw * 3,
                                    img.rgb.data() + (size_t(r.y0 + y) * img.width + r.x0) * 3,
                                    size_t(cw) * 3);
                    }

                    // 2. 方向分类 cls (48x192)
                    int cls_rw = std::clamp(static_cast<int>(std::ceil(48.0f * cw / std::max(1, ch))), 1, 192);
                    std::vector<uint8_t> cls_rgb;
                    resize_rgb_bilinear(crop, cls_rw, 48, cls_rgb);
                    std::vector<float> cls_in, cls_out;
                    std::vector<int64_t> cls_odims;
                    rgb_to_ocr_nchw(cls_rgb.data(), cls_rw, 48, 192, cls_in);
                    bool cls_ok = use_gles
                        ? ocr_cls_gl->run(cls_in.data(), {1, 3, 48, 192}, cls_out, cls_odims)
                        : ocr_cls_vk->run(cls_in.data(), {1, 3, 48, 192}, cls_out, cls_odims);
                    if (cls_ok && cls_out.size() >= 2 && cls_out[1] > cls_out[0] && cls_out[1] >= 0.9f) {
                        std::vector<uint8_t> rot(crop.rgb.size());
                        for (int y = 0; y < ch; ++y) {
                            for (int x = 0; x < cw; ++x) {
                                const uint8_t* sp = crop.rgb.data() + (size_t(y) * cw + x) * 3;
                                uint8_t* dp = rot.data() + (size_t(ch - 1 - y) * cw + (cw - 1 - x)) * 3;
                                dp[0] = sp[0]; dp[1] = sp[1]; dp[2] = sp[2];
                            }
                        }
                        crop.rgb.swap(rot);
                    }

                    // 3. 文本识别 rec（对齐 Android RecognitionDecoder：固定 48x320 右侧补 0，且复用 Vulkan 显存池零重建）
                    constexpr int REC_W = 320;
                    int rec_rw = std::clamp(static_cast<int>(std::ceil(48.0f * cw / std::max(1, ch))), 1, REC_W);
                    std::vector<uint8_t> rec_rgb;
                    resize_rgb_bilinear(crop, rec_rw, 48, rec_rgb);
                    std::vector<float> rec_in, rec_out;
                    std::vector<int64_t> rec_odims;
                    rgb_to_ocr_nchw(rec_rgb.data(), rec_rw, 48, REC_W, rec_in);
                    bool rec_ok = use_gles
                        ? ocr_rec_gl->run(rec_in.data(), {1, 3, 48, REC_W}, rec_out, rec_odims)
                        : ocr_rec_vk->run(rec_in.data(), {1, 3, 48, REC_W}, rec_out, rec_odims);
                    if (!rec_ok || rec_odims.size() != 3) continue;

                    // 4. CTC 贪心解码（index 0 为 blank）
                    int T = static_cast<int>(rec_odims[1]);
                    int V = static_cast<int>(rec_odims[2]);
                    std::string text;
                    double conf_sum = 0.0;
                    int emitted = 0, prev_idx = -1;
                    for (int t = 0; t < T; ++t) {
                        const float* row = rec_out.data() + size_t(t) * V;
                        int best = 0;
                        float best_v = row[0];
                        for (int v = 1; v < V; ++v) {
                            if (row[v] > best_v) { best_v = row[v]; best = v; }
                        }
                        if (best != 0 && best != prev_idx && static_cast<size_t>(best - 1) < ocr_dict.size()) {
                            text += ocr_dict[best - 1];
                            conf_sum += std::clamp(best_v, 0.0f, 1.0f);
                            emitted++;
                        }
                        prev_idx = best;
                    }
                    if (text.empty()) continue;
                    float score = emitted > 0 ? static_cast<float>(conf_sum / emitted) : 0.0f;
                    if (!full_text.empty()) full_text += "\n";
                    full_text += text;
                    boxes_json.push_back({
                        {"text", text},
                        {"score", score},
                        {"points", {{r.x0, r.y0}, {r.x1, r.y0}, {r.x1, r.y1}, {r.x0, r.y1}}}
                    });
                }

                double total_ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t_total0).count();
                emit_json({
                    {"type", "result"},
                    {"id", req_id},
                    {"data", {
                        {"success", true},
                        {"requestId", req_id},
                        {"kind", "ocr"},
                        {"elapsedMs", static_cast<long long>(std::llround(total_ms))},
                        {"affinityStatus", "server-gpu"},
                        {"text", full_text},
                        {"imageWidth", img.width},
                        {"imageHeight", img.height},
                        {"boxes", boxes_json}
                    }}
                });
            } else {
                emit_json({{"type", "error"}, {"id", req_id}, {"error", "不支持的视觉任务类型: " + type}});
            }
        } catch (const std::exception& e) {
            emit_json({{"type", "error"}, {"id", req_id}, {"error", e.what()}});
        }
    }
    return 0;
}
