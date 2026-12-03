#include "onnx_loader.h"
#include "vk_runtime.h"
#include "vk_gfx_runtime.h"
#include "gles_runtime.h"
#include "vp_onnx_loader.h"
#include "vp_vk_runtime.h"
#include "vp_gles_runtime.h"
#include "fbank.h"

#include <jni.h>
#include <algorithm>
#include <cstdio>
#include <dirent.h>
#include <fstream>
#include <memory>
#include <mutex>
#include <sched.h>
#include <string>
#include <unistd.h>
#include <vector>

namespace {

enum class ActiveGpuEngine {
    VK_COMPUTE = 0,
    VK_GFX_MRT4 = 1,
    GLES_MRT4 = 2,
};

struct VulkanAsrContext {
    std::mutex mu;
    std::unique_ptr<SenseVoiceFrontend> frontend;
    SenseVoiceTokenizer tokenizer;
    ActiveGpuEngine engine = ActiveGpuEngine::VK_COMPUTE;
    VkSenseVoiceRuntime runtime;
    VkGfxSenseVoiceRuntime gfx_runtime;
    GlesSenseVoiceRuntime gles_runtime;
    std::string backend_info;
};

std::string jstring_to_utf8(JNIEnv* env, jstring s) {
    if (!s) return "";
    const char* c = env->GetStringUTFChars(s, nullptr);
    if (!c) return "";
    std::string out(c);
    env->ReleaseStringUTFChars(s, c);
    return out;
}

} // namespace

// gpuMode:
//   0 = AUTO (INT8-Dot -> Vulkan MRT4 -> OpenGL MRT4 -> Vulkan Compute)
//   1 = VULKAN_MRT4 (FP16)
//   2 = OPENGL_MRT4_FP16
//   3 = OPENGL_MRT4_FP32
//   4 = VULKAN_COMPUTE_INT8_DOT (allows software-emulated if extension exists)
//   5 = VULKAN_COMPUTE_FP16
//   6 = VULKAN_COMPUTE_FP32
static jlong create_gpu_context(const std::string& model_path, const std::string& tokens_path, int gpu_mode, bool low_priority) {
    auto ctx = std::make_unique<VulkanAsrContext>();
    if (!ctx->tokenizer.load(tokens_path)) {
        return 0;
    }

    auto try_vk_gfx = [&]() -> bool {
        SenseVoiceModel model;
        if (!load_sensevoice_onnx(model_path, model, WeightPackMode::TEX_2D_RGBA8)) return false;
        if (!ctx->gfx_runtime.init(model, 256, low_priority)) { ctx->gfx_runtime.destroy(); return false; }
        ctx->frontend = std::make_unique<SenseVoiceFrontend>(model.meta);
        ctx->engine = ActiveGpuEngine::VK_GFX_MRT4;
        ctx->backend_info = ctx->gfx_runtime.tier_label() + " · " + ctx->gfx_runtime.device_name();
        return true;
    };

    auto try_gles = [&](bool allow_fp16) -> bool {
        SenseVoiceModel model;
        if (!load_sensevoice_onnx(model_path, model, WeightPackMode::TEX_2D_RGBA8)) return false;
        if (!ctx->gles_runtime.init(model, 256, allow_fp16, low_priority)) { ctx->gles_runtime.destroy(); return false; }
        ctx->frontend = std::make_unique<SenseVoiceFrontend>(model.meta);
        ctx->engine = ActiveGpuEngine::GLES_MRT4;
        ctx->backend_info = ctx->gles_runtime.tier_label() + " · " + ctx->gles_runtime.device_name();
        return true;
    };

    auto try_vk_compute = [&](GpuTier tier, const std::string& label_override) -> bool {
        SenseVoiceModel model;
        WeightPackMode pm = (tier == GpuTier::INT8_DOT) ? WeightPackMode::SSBO_INT8_DOT : WeightPackMode::SSBO_U8_32x64;
        if (!load_sensevoice_onnx(model_path, model, pm)) return false;
        if (!ctx->runtime.init(model, 256, tier, false, low_priority)) { ctx->runtime.destroy(); return false; }
        ctx->frontend = std::make_unique<SenseVoiceFrontend>(model.meta);
        ctx->engine = ActiveGpuEngine::VK_COMPUTE;
        std::string lbl = label_override.empty() ? ctx->runtime.tier_label() : label_override;
        if (low_priority && !label_override.empty()) {
            lbl += ctx->runtime.has_hw_low_priority() ? " (防卡顿·低优)" : " (防卡顿·小块)";
        }
        ctx->backend_info = lbl + " · " + ctx->runtime.device_name();
        return true;
    };

    bool ok = false;
    if (gpu_mode == 1) {
        ok = try_vk_gfx();
    } else if (gpu_mode == 2) {
        ok = try_gles(true);
    } else if (gpu_mode == 3) {
        ok = try_gles(false);
    } else if (gpu_mode == 4) {
        std::string diag;
        GpuTier t = VkSenseVoiceRuntime::probe_gpu_tier(true, false, true, &diag);
        if (t == GpuTier::INT8_DOT) ok = try_vk_compute(GpuTier::INT8_DOT, diag);
    } else if (gpu_mode == 5) {
        std::string diag;
        GpuTier t = VkSenseVoiceRuntime::probe_gpu_tier(false, true, false, &diag);
        if (t == GpuTier::FP16) ok = try_vk_compute(GpuTier::FP16, "Vulkan Compute FP16");
    } else if (gpu_mode == 6) {
        ok = try_vk_compute(GpuTier::FP32, "Vulkan Compute FP32");
    } else {
        std::string diag;
        GpuTier tier = VkSenseVoiceRuntime::probe_gpu_tier(true, true, false, &diag);
        if (tier == GpuTier::INT8_DOT) {
            ok = try_vk_compute(tier, diag) || try_vk_gfx() || try_gles(true);
        } else {
            ok = try_vk_gfx() || try_gles(true) || try_vk_compute(tier, diag);
        }
    }
    return ok ? reinterpret_cast<jlong>(ctx.release()) : 0;
}

extern "C" JNIEXPORT jlong JNICALL
Java_com_aasc_asr_VulkanAsrNative_nativeCreate(JNIEnv* env, jclass, jstring jModelPath, jstring jTokensPath) {
    return create_gpu_context(jstring_to_utf8(env, jModelPath), jstring_to_utf8(env, jTokensPath), 0, false);
}

extern "C" JNIEXPORT jlong JNICALL
Java_com_aasc_asr_VulkanAsrNative_nativeCreateWithMode(JNIEnv* env, jclass, jstring jModelPath, jstring jTokensPath, jint gpuMode) {
    return create_gpu_context(jstring_to_utf8(env, jModelPath), jstring_to_utf8(env, jTokensPath), static_cast<int>(gpuMode), false);
}

extern "C" JNIEXPORT jlong JNICALL
Java_com_aasc_asr_VulkanAsrNative_nativeCreateWithOptions(JNIEnv* env, jclass, jstring jModelPath, jstring jTokensPath,
                                                          jint gpuMode, jboolean jLowPriority) {
    return create_gpu_context(jstring_to_utf8(env, jModelPath), jstring_to_utf8(env, jTokensPath),
                              static_cast<int>(gpuMode), jLowPriority == JNI_TRUE);
}

extern "C" JNIEXPORT jstring JNICALL
Java_com_aasc_asr_VulkanAsrNative_nativeGetBackendInfo(JNIEnv* env, jclass, jlong handle) {
    if (!handle) return env->NewStringUTF("");
    auto* ctx = reinterpret_cast<VulkanAsrContext*>(handle);
    return env->NewStringUTF(ctx->backend_info.c_str());
}

extern "C" JNIEXPORT jstring JNICALL
Java_com_aasc_asr_VulkanAsrNative_nativeRecognize(JNIEnv* env, jclass, jlong handle,
                                                   jfloatArray jSamples, jstring jLang, jboolean jUseItn) {
    if (!handle || !jSamples) return env->NewStringUTF("");
    auto* ctx = reinterpret_cast<VulkanAsrContext*>(handle);
    std::lock_guard<std::mutex> lk(ctx->mu);

    jsize n = env->GetArrayLength(jSamples);
    if (n <= 0) return env->NewStringUTF("");
    jfloat* ptr = env->GetFloatArrayElements(jSamples, nullptr);
    if (!ptr) return env->NewStringUTF("");

    std::vector<float> feats;
    uint32_t T_raw = ctx->frontend->compute(ptr, static_cast<size_t>(n), feats);
    env->ReleaseFloatArrayElements(jSamples, ptr, JNI_ABORT);

    if (T_raw == 0) return env->NewStringUTF("");

    std::string lang = jstring_to_utf8(env, jLang);
    uint32_t lang_id = static_cast<uint32_t>(ctx->frontend->resolve_language(lang));
    uint32_t tn_id = static_cast<uint32_t>(ctx->frontend->resolve_text_norm(jUseItn == JNI_TRUE));

    uint32_t T_out = T_raw + 4;
    std::string text;
    if (ctx->engine == ActiveGpuEngine::VK_GFX_MRT4) {
        std::vector<int32_t> ids;
        if (!ctx->gfx_runtime.run_argmax(feats.data(), T_raw, lang_id, tn_id, ids, false, nullptr)) {
            return env->NewStringUTF("");
        }
        text = ctx->tokenizer.decode_ids(ids.data(), T_out);
    } else if (ctx->engine == ActiveGpuEngine::GLES_MRT4) {
        std::vector<int32_t> ids;
        if (!ctx->gles_runtime.run_argmax(feats.data(), T_raw, lang_id, tn_id, ids)) {
            return env->NewStringUTF("");
        }
        text = ctx->tokenizer.decode_ids(ids.data(), T_out);
    } else {
        std::vector<float> logits;
        if (!ctx->runtime.run(feats.data(), T_raw, lang_id, tn_id, logits, false, nullptr)) {
            return env->NewStringUTF("");
        }
        text = ctx->tokenizer.decode_ctc(logits.data(), T_out, ctx->runtime.vocab_size());
    }
    return env->NewStringUTF(text.c_str());
}

extern "C" JNIEXPORT void JNICALL
Java_com_aasc_asr_VulkanAsrNative_nativeRelease(JNIEnv*, jclass, jlong handle) {
    if (!handle) return;
    auto* ctx = reinterpret_cast<VulkanAsrContext*>(handle);
    delete ctx;
}

// ======================= GPU Voiceprint (ERes2Net-base) JNI =======================

namespace {

struct GpuVoiceprintContext {
    std::mutex mu;
    VoiceprintFrontend frontend;
    bool use_gles = true;
    VpGlesRuntime gles_rt;
    VpVkRuntime vk_rt;
    int emb_dim = 512;
    std::string backend_info;
};

} // namespace

// vpMode: 0 = AUTO (OpenGL MRT4-FP16 -> Vulkan Compute), 1 = OPENGL_MRT4_FP16, 2 = VULKAN_COMPUTE
extern "C" JNIEXPORT jlong JNICALL
Java_com_aasc_asr_VulkanAsrNative_nativeVpCreate(JNIEnv* env, jclass, jstring jModelPath, jint vpMode) {
    std::string model_path = jstring_to_utf8(env, jModelPath);
    if (model_path.empty()) return 0;

    Eres2NetModel model;
    if (!load_eres2net_onnx(model_path, model)) {
        return 0;
    }

    auto ctx = std::make_unique<GpuVoiceprintContext>();
    ctx->emb_dim = model.emb_dim;

    auto try_gles = [&]() -> bool {
        if (!ctx->gles_rt.init(model, 400, true)) {
            ctx->gles_rt.destroy();
            return false;
        }
        ctx->use_gles = true;
        ctx->backend_info = ctx->gles_rt.tier_label() + " · " + ctx->gles_rt.device_name();
        return true;
    };

    auto try_vk = [&]() -> bool {
        if (!ctx->vk_rt.init(model, 400, true)) {
            ctx->vk_rt.destroy();
            return false;
        }
        ctx->use_gles = false;
        ctx->backend_info = ctx->vk_rt.tier_label() + " · " + ctx->vk_rt.device_name();
        return true;
    };

    bool ok = false;
    if (vpMode == 1) {
        ok = try_gles();
    } else if (vpMode == 2) {
        ok = try_vk();
    } else {
        ok = try_gles() || try_vk();
    }
    return ok ? reinterpret_cast<jlong>(ctx.release()) : 0;
}

extern "C" JNIEXPORT jstring JNICALL
Java_com_aasc_asr_VulkanAsrNative_nativeVpGetBackendInfo(JNIEnv* env, jclass, jlong handle) {
    if (!handle) return env->NewStringUTF("");
    auto* ctx = reinterpret_cast<GpuVoiceprintContext*>(handle);
    return env->NewStringUTF(ctx->backend_info.c_str());
}

extern "C" JNIEXPORT jint JNICALL
Java_com_aasc_asr_VulkanAsrNative_nativeVpGetDim(JNIEnv*, jclass, jlong handle) {
    if (!handle) return 0;
    auto* ctx = reinterpret_cast<GpuVoiceprintContext*>(handle);
    return static_cast<jint>(ctx->emb_dim);
}

extern "C" JNIEXPORT jfloatArray JNICALL
Java_com_aasc_asr_VulkanAsrNative_nativeVpExtract(JNIEnv* env, jclass, jlong handle, jfloatArray jSamples) {
    if (!handle || !jSamples) return nullptr;
    auto* ctx = reinterpret_cast<GpuVoiceprintContext*>(handle);
    std::lock_guard<std::mutex> lk(ctx->mu);

    jsize n = env->GetArrayLength(jSamples);
    if (n <= 0) return nullptr;
    jfloat* ptr = env->GetFloatArrayElements(jSamples, nullptr);
    if (!ptr) return nullptr;

    std::vector<float> feats;
    uint32_t T = ctx->frontend.compute(ptr, static_cast<size_t>(n), feats);
    env->ReleaseFloatArrayElements(jSamples, ptr, JNI_ABORT);
    if (T == 0) return nullptr;

    std::vector<float> emb;
    bool ok = ctx->use_gles
        ? ctx->gles_rt.run(feats.data(), static_cast<int>(T), emb)
        : ctx->vk_rt.run(feats.data(), static_cast<int>(T), emb);
    if (!ok || emb.empty()) return nullptr;

    jfloatArray out = env->NewFloatArray(static_cast<jsize>(emb.size()));
    if (!out) return nullptr;
    env->SetFloatArrayRegion(out, 0, static_cast<jsize>(emb.size()), emb.data());
    return out;
}

extern "C" JNIEXPORT void JNICALL
Java_com_aasc_asr_VulkanAsrNative_nativeVpRelease(JNIEnv*, jclass, jlong handle) {
    if (!handle) return;
    auto* ctx = reinterpret_cast<GpuVoiceprintContext*>(handle);
    delete ctx;
}

namespace {

struct CpuInfo {
    int id;
    long max_khz;
};

std::vector<CpuInfo> read_cpu_topology() {
    long ncpu = sysconf(_SC_NPROCESSORS_CONF);
    if (ncpu <= 0) ncpu = 1;
    if (ncpu > 64) ncpu = 64;
    std::vector<CpuInfo> cpus;
    cpus.reserve(static_cast<size_t>(ncpu));
    for (int i = 0; i < static_cast<int>(ncpu); i++) {
        char path[128];
        snprintf(path, sizeof(path), "/sys/devices/system/cpu/cpu%d/cpufreq/cpuinfo_max_freq", i);
        long freq = 0;
        std::ifstream f(path);
        if (f >> freq && freq > 0) {
            cpus.push_back({i, freq});
        } else {
            // Fallback: check cpuinfo_cur_freq or scaling_max_freq
            snprintf(path, sizeof(path), "/sys/devices/system/cpu/cpu%d/cpufreq/scaling_max_freq", i);
            std::ifstream f2(path);
            if (!(f2 >> freq) || freq <= 0) freq = 0;
            cpus.push_back({i, freq});
        }
    }
    return cpus;
}

bool set_tid_affinity(pid_t tid, const std::vector<int>& cpu_ids) {
    cpu_set_t mask;
    CPU_ZERO(&mask);
    for (int id : cpu_ids) {
        if (id >= 0 && id < CPU_SETSIZE) CPU_SET(id, &mask);
    }
    if (CPU_COUNT(&mask) == 0) return false;
    return sched_setaffinity(tid, sizeof(mask), &mask) == 0;
}

std::vector<int> list_self_tids() {
    std::vector<int> tids;
    DIR* dir = opendir("/proc/self/task");
    if (!dir) return tids;
    while (struct dirent* ent = readdir(dir)) {
        if (ent->d_name[0] >= '0' && ent->d_name[0] <= '9') {
            tids.push_back(atoi(ent->d_name));
        }
    }
    closedir(dir);
    return tids;
}

} // namespace

// Returns int array of [cpu0_max_khz, cpu1_max_khz, ...] for all CPUs.
extern "C" JNIEXPORT jintArray JNICALL
Java_com_aasc_asr_VulkanAsrNative_nativeGetCpuMaxFreqs(JNIEnv* env, jclass) {
    auto cpus = read_cpu_topology();
    jintArray arr = env->NewIntArray(static_cast<jsize>(cpus.size()));
    if (!arr) return nullptr;
    std::vector<jint> freqs(cpus.size());
    for (size_t i = 0; i < cpus.size(); i++) {
        freqs[i] = static_cast<jint>(cpus[i].max_khz);
    }
    env->SetIntArrayRegion(arr, 0, static_cast<jsize>(freqs.size()), freqs.data());
    return arr;
}

// Snapshot current process thread IDs from /proc/self/task.
extern "C" JNIEXPORT jintArray JNICALL
Java_com_aasc_asr_VulkanAsrNative_nativeListSelfTids(JNIEnv* env, jclass) {
    auto tids = list_self_tids();
    jintArray arr = env->NewIntArray(static_cast<jsize>(tids.size()));
    if (!arr) return nullptr;
    std::vector<jint> tmp(tids.begin(), tids.end());
    env->SetIntArrayRegion(arr, 0, static_cast<jsize>(tmp.size()), tmp.data());
    return arr;
}

// Pin current thread (tid==0) or specific tids to the given CPU IDs via sched_setaffinity.
extern "C" JNIEXPORT jboolean JNICALL
Java_com_aasc_asr_VulkanAsrNative_nativeSetThreadAffinity(JNIEnv* env, jclass, jintArray jTids, jintArray jCpuIds) {
    if (!jCpuIds) return JNI_FALSE;
    jsize ncpu = env->GetArrayLength(jCpuIds);
    if (ncpu <= 0) return JNI_FALSE;
    std::vector<int> cpu_ids(static_cast<size_t>(ncpu));
    env->GetIntArrayRegion(jCpuIds, 0, ncpu, cpu_ids.data());

    if (!jTids || env->GetArrayLength(jTids) == 0) {
        return set_tid_affinity(0, cpu_ids) ? JNI_TRUE : JNI_FALSE;
    }

    jsize ntids = env->GetArrayLength(jTids);
    std::vector<int> tids(static_cast<size_t>(ntids));
    env->GetIntArrayRegion(jTids, 0, ntids, tids.data());
    bool any_ok = false;
    for (int tid : tids) {
        if (set_tid_affinity(static_cast<pid_t>(tid), cpu_ids)) any_ok = true;
    }
    return any_ok ? JNI_TRUE : JNI_FALSE;
}

