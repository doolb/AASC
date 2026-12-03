#include "audio-runtime.h"
#include <jni.h>
#include <memory>
#include <stdexcept>

namespace {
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
