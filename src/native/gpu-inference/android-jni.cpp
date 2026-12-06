#include "audio-runtime.h"
#include "vision_vk_runtime.h"
#include <jni.h>
#include <memory>
#include <mutex>
#include <stdexcept>
#include <vector>

namespace {
std::mutex g_vision_vk_mutex;
std::unique_ptr<VisionVkContext> g_vision_vk_ctx;
bool g_vision_vk_tried = false;

VisionVkContext* get_vision_vk_context() {
    if (!g_vision_vk_tried) {
        g_vision_vk_tried = true;
        auto ctx = std::make_unique<VisionVkContext>();
        if (ctx->init()) g_vision_vk_ctx = std::move(ctx);
    }
    return g_vision_vk_ctx.get();
}
std::string text(JNIEnv* env, jstring value) {
    if (!value) return "";
    const char* bytes = env->GetStringUTFChars(value, nullptr);
    if (!bytes) throw std::runtime_error("JNI字符串读取失败");
    std::string result(bytes); env->ReleaseStringUTFChars(value, bytes); return result;
}
std::vector<float> samples(JNIEnv* env, jfloatArray input) {
    if (!input) throw std::runtime_error("音频为空");
    std::vector<float> result(env->GetArrayLength(input));
    env->GetFloatArrayRegion(input, 0, result.size(), result.data()); return result;
}
void error(JNIEnv* env, const std::exception& failure) {
    auto type = env->FindClass("java/lang/IllegalStateException");
    if (type) { env->ThrowNew(type, failure.what()); env->DeleteLocalRef(type); }
}
}
extern "C" JNIEXPORT jlong JNICALL Java_com_aasc_display_GpuAudioNative_createAsr(
    JNIEnv* env, jobject, jstring model, jstring tokens, jstring backend, jboolean smooth) {
    try {
        auto runtime = std::make_unique<aasc_gpu::AsrRuntime>();
        if (!runtime->load(text(env, model), text(env, tokens), text(env, backend), smooth)) throw std::runtime_error("GPU ASR初始化失败");
        return reinterpret_cast<jlong>(runtime.release());
    } catch (const std::exception& failure) { error(env, failure); return 0; }
}
extern "C" JNIEXPORT jstring JNICALL Java_com_aasc_display_GpuAudioNative_recognize(
    JNIEnv* env, jobject, jlong pointer, jfloatArray input, jstring language) {
    try {
        if (!pointer) throw std::runtime_error("GPU ASR未加载");
        const auto values = samples(env, input);
        const auto result = reinterpret_cast<aasc_gpu::AsrRuntime*>(pointer)->recognize(values.data(), values.size(), text(env, language));
        return env->NewStringUTF(result.c_str());
    } catch (const std::exception& failure) { error(env, failure); return nullptr; }
}
extern "C" JNIEXPORT jstring JNICALL Java_com_aasc_display_GpuAudioNative_asrDevice(JNIEnv* env, jobject, jlong pointer) {
    return env->NewStringUTF(pointer ? reinterpret_cast<aasc_gpu::AsrRuntime*>(pointer)->device.c_str() : "");
}
extern "C" JNIEXPORT void JNICALL Java_com_aasc_display_GpuAudioNative_releaseAsr(JNIEnv*, jobject, jlong pointer) {
    delete reinterpret_cast<aasc_gpu::AsrRuntime*>(pointer);
}
extern "C" JNIEXPORT jlong JNICALL Java_com_aasc_display_GpuAudioNative_createVoiceprint(
    JNIEnv* env, jobject, jstring model, jstring backend, jboolean smooth) {
    try {
        auto runtime = std::make_unique<aasc_gpu::VoiceprintRuntime>();
        if (!runtime->load(text(env, model), text(env, backend), smooth)) throw std::runtime_error("GPU声纹初始化失败");
        return reinterpret_cast<jlong>(runtime.release());
    } catch (const std::exception& failure) { error(env, failure); return 0; }
}
extern "C" JNIEXPORT jfloatArray JNICALL Java_com_aasc_display_GpuAudioNative_extract(
    JNIEnv* env, jobject, jlong pointer, jfloatArray input) {
    try {
        if (!pointer) throw std::runtime_error("GPU声纹未加载");
        const auto values = samples(env, input);
        const auto embedding = reinterpret_cast<aasc_gpu::VoiceprintRuntime*>(pointer)->extract(values.data(), values.size());
        auto output = env->NewFloatArray(embedding.size());
        env->SetFloatArrayRegion(output, 0, embedding.size(), embedding.data()); return output;
    } catch (const std::exception& failure) { error(env, failure); return nullptr; }
}
extern "C" JNIEXPORT jstring JNICALL Java_com_aasc_display_GpuAudioNative_voiceprintDevice(JNIEnv* env, jobject, jlong pointer) {
    return env->NewStringUTF(pointer ? reinterpret_cast<aasc_gpu::VoiceprintRuntime*>(pointer)->device.c_str() : "");
}
extern "C" JNIEXPORT void JNICALL Java_com_aasc_display_GpuAudioNative_releaseVoiceprint(JNIEnv*, jobject, jlong pointer) {
    delete reinterpret_cast<aasc_gpu::VoiceprintRuntime*>(pointer);
}

// ===================== 自研 Vulkan NC4HW4-FP16(uvec2) 视觉推理 JNI =====================

extern "C" JNIEXPORT jlong JNICALL Java_com_aasc_display_vision_VisionVulkanNative_nativeCreateSession(
    JNIEnv* env, jclass, jstring modelPath) {
    try {
        std::lock_guard<std::mutex> lock(g_vision_vk_mutex);
        VisionVkContext* ctx = get_vision_vk_context();
        if (!ctx) return 0;
        auto sess = std::make_unique<VisionVkSession>();
        if (!sess->load(ctx, text(env, modelPath))) return 0;
        return reinterpret_cast<jlong>(sess.release());
    } catch (...) {
        return 0;
    }
}

extern "C" JNIEXPORT jfloatArray JNICALL Java_com_aasc_display_vision_VisionVulkanNative_nativeRunSession(
    JNIEnv* env, jclass, jlong pointer, jfloatArray input, jlongArray dims, jlongArray shapeOut) {
    try {
        if (!pointer || !input || !dims || !shapeOut) return nullptr;
        std::lock_guard<std::mutex> lock(g_vision_vk_mutex);
        auto* sess = reinterpret_cast<VisionVkSession*>(pointer);

        const jsize inLen = env->GetArrayLength(input);
        std::vector<float> inVec(static_cast<size_t>(inLen));
        env->GetFloatArrayRegion(input, 0, inLen, inVec.data());

        const jsize dimLen = env->GetArrayLength(dims);
        std::vector<jlong> rawDims(static_cast<size_t>(dimLen));
        env->GetLongArrayRegion(dims, 0, dimLen, rawDims.data());
        std::vector<int64_t> inDims(rawDims.begin(), rawDims.end());

        std::vector<float> outVec;
        std::vector<int64_t> outDims;
        if (!sess->run(inVec.data(), inDims, outVec, outDims)) return nullptr;

        jlong shapeBuf[8] = {0};
        const size_t rank = std::min<size_t>(outDims.size(), 7);
        shapeBuf[0] = static_cast<jlong>(rank);
        for (size_t i = 0; i < rank; ++i) shapeBuf[i + 1] = static_cast<jlong>(outDims[i]);
        env->SetLongArrayRegion(shapeOut, 0, std::min<jsize>(env->GetArrayLength(shapeOut), 8), shapeBuf);

        jfloatArray outArr = env->NewFloatArray(static_cast<jsize>(outVec.size()));
        if (!outArr) return nullptr;
        env->SetFloatArrayRegion(outArr, 0, static_cast<jsize>(outVec.size()), outVec.data());
        return outArr;
    } catch (...) {
        return nullptr;
    }
}

extern "C" JNIEXPORT jstring JNICALL Java_com_aasc_display_vision_VisionVulkanNative_nativeDeviceName(
    JNIEnv* env, jclass) {
    std::lock_guard<std::mutex> lock(g_vision_vk_mutex);
    VisionVkContext* ctx = get_vision_vk_context();
    return env->NewStringUTF(ctx ? ctx->device_name().c_str() : "");
}

extern "C" JNIEXPORT void JNICALL Java_com_aasc_display_vision_VisionVulkanNative_nativeReleaseSession(
    JNIEnv*, jclass, jlong pointer) {
    if (!pointer) return;
    std::lock_guard<std::mutex> lock(g_vision_vk_mutex);
    delete reinterpret_cast<VisionVkSession*>(pointer);
}
