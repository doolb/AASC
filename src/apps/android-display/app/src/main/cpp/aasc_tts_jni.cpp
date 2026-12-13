// Android JNI 桥接：将自研纯 C++17 晓晓文本前端与声学引擎封装为 libaasc_tts.so，
// 零第三方依赖、只读 mmap 共享前端与声学权重，支持多槽位并发合成。
#include <jni.h>
#include <android/log.h>
#include <cstdint>
#include <memory>
#include <string>
#include <vector>

#include "aasc_tts_engine.hpp"
#include "cpp_frontend/prosody_encoder.hpp"

#define AASC_TTS_LOG_TAG "AascTtsJni"
#define LOGE(...) __android_log_print(ANDROID_LOG_ERROR, AASC_TTS_LOG_TAG, __VA_ARGS__)
#define LOGI(...) __android_log_print(ANDROID_LOG_INFO, AASC_TTS_LOG_TAG, __VA_ARGS__)

namespace {

struct AascTtsRuntime {
    cpp_frontend::XiaoxiaoFrontend frontend;
    aasc_tts::AascTtsEngine engine;

    AascTtsRuntime(const std::string& modelDir, const std::string& weightsDir, bool winSaturate)
        : frontend(modelDir), engine(weightsDir, winSaturate) {}
};

static std::string jstringToUtf8(JNIEnv* env, jstring value) {
    if (!value) return {};
    const jsize utf16Len = env->GetStringLength(value);
    const jchar* chars = env->GetStringChars(value, nullptr);
    if (!chars) return {};
    std::string out;
    out.reserve(size_t(utf16Len) * 3);
    for (jsize i = 0; i < utf16Len; ++i) {
        uint32_t cp = chars[i];
        if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < utf16Len) {
            uint32_t low = chars[i + 1];
            if (low >= 0xdc00 && low <= 0xdfff) {
                cp = 0x10000 + ((cp - 0xd800) << 10) + (low - 0xdc00);
                ++i;
            }
        }
        if (cp < 0x80) {
            out.push_back(char(cp));
        } else if (cp < 0x800) {
            out.push_back(char(0xc0 | (cp >> 6)));
            out.push_back(char(0x80 | (cp & 0x3f)));
        } else if (cp < 0x10000) {
            out.push_back(char(0xe0 | (cp >> 12)));
            out.push_back(char(0x80 | ((cp >> 6) & 0x3f)));
            out.push_back(char(0x80 | (cp & 0x3f)));
        } else {
            out.push_back(char(0xf0 | (cp >> 18)));
            out.push_back(char(0x80 | ((cp >> 12) & 0x3f)));
            out.push_back(char(0x80 | ((cp >> 6) & 0x3f)));
            out.push_back(char(0x80 | (cp & 0x3f)));
        }
    }
    env->ReleaseStringChars(value, chars);
    return out;
}

static std::u16string jstringToUtf16(JNIEnv* env, jstring value) {
    if (!value) return {};
    const jsize len = env->GetStringLength(value);
    const jchar* chars = env->GetStringChars(value, nullptr);
    if (!chars) return {};
    std::u16string out(reinterpret_cast<const char16_t*>(chars), size_t(len));
    env->ReleaseStringChars(value, chars);
    return out;
}

static void throwRuntimeException(JNIEnv* env, const char* message) {
    jclass cls = env->FindClass("java/lang/RuntimeException");
    if (cls) {
        env->ThrowNew(cls, message ? message : "原生 TTS 内部错误");
        env->DeleteLocalRef(cls);
    }
}

static aasc_tts::Json makeJsonInt(int64_t v) {
    aasc_tts::Json j;
    j.kind = aasc_tts::Json::Number;
    j.number = double(v);
    j.integer = true;
    return j;
}

static aasc_tts::Json makeJsonDouble(double v) {
    aasc_tts::Json j;
    j.kind = aasc_tts::Json::Number;
    j.number = v;
    j.integer = false;
    return j;
}

static bool looksLikeSsml(const std::u16string& s) {
    size_t i = 0;
    while (i < s.size() && (s[i] == u' ' || s[i] == u'\t' || s[i] == u'\r' || s[i] == u'\n')) ++i;
    return i + 6 <= s.size() &&
           s[i] == u'<' && s[i + 1] == u's' && s[i + 2] == u'p' &&
           s[i + 3] == u'e' && s[i + 4] == u'a' && s[i + 5] == u'k';
}

} // namespace

extern "C" {

JNIEXPORT jlong JNICALL
Java_com_aasc_display_NativeTtsBridge_nativeCreate(
    JNIEnv* env,
    jobject /* thiz */,
    jstring jModelDir,
    jstring jWeightsDir,
    jboolean winSaturate
) {
    try {
        const std::string modelDir = jstringToUtf8(env, jModelDir);
        const std::string weightsDir = jstringToUtf8(env, jWeightsDir);
        auto runtime = std::make_unique<AascTtsRuntime>(modelDir, weightsDir, winSaturate == JNI_TRUE);
        LOGI("AascTtsRuntime 初始化完成: modelDir=%s", modelDir.c_str());
        return reinterpret_cast<jlong>(runtime.release());
    } catch (const std::exception& e) {
        LOGE("AascTtsRuntime 初始化失败: %s", e.what());
        throwRuntimeException(env, e.what());
        return 0;
    } catch (...) {
        LOGE("AascTtsRuntime 初始化失败: 未知异常");
        throwRuntimeException(env, "原生 TTS 初始化失败");
        return 0;
    }
}

JNIEXPORT jbyteArray JNICALL
Java_com_aasc_display_NativeTtsBridge_nativeSynthesize(
    JNIEnv* env,
    jobject /* thiz */,
    jlong handle,
    jstring jText,
    jint speed
) {
    if (handle == 0) {
        throwRuntimeException(env, "原生 TTS 句柄无效");
        return nullptr;
    }
    if (speed < -10 || speed > 10) {
        throwRuntimeException(env, "原生 TTS 语速参数无效");
        return nullptr;
    }
    try {
        auto* rt = reinterpret_cast<AascTtsRuntime*>(handle);
        const std::u16string inputU16 = jstringToUtf16(env, jText);
        if (inputU16.empty()) {
            throwRuntimeException(env, "合成文本为空");
            return nullptr;
        }
        const bool isSsml = looksLikeSsml(inputU16);
        const cpp_frontend::EncodedRequest encoded = isSsml
            ? rt->frontend.prepareSsml(inputU16)
            : rt->frontend.preparePlain(inputU16);

        aasc_tts::Json synthReq;
        synthReq.kind = aasc_tts::Json::Object;
        aasc_tts::Json idJson;
        idJson.kind = aasc_tts::Json::String;
        idJson.str = "android";
        synthReq.object["id"] = std::move(idJson);
        synthReq.object["speed"] = makeJsonInt(int64_t(speed));

        aasc_tts::Json chunksJson;
        chunksJson.kind = aasc_tts::Json::Array;
        chunksJson.array.reserve(encoded.segments.size());

        aasc_tts::Json silencesJson;
        silencesJson.kind = aasc_tts::Json::Array;
        silencesJson.array.reserve(encoded.segments.size());

        aasc_tts::Json ratesJson;
        ratesJson.kind = aasc_tts::Json::Array;
        ratesJson.array.reserve(encoded.segments.size());

        for (const auto& seg : encoded.segments) {
            aasc_tts::Json chunk;
            chunk.kind = aasc_tts::Json::Array;
            chunk.array.reserve(seg.phoneIds.size());
            for (int32_t pid : seg.phoneIds) chunk.array.push_back(makeJsonInt(pid));
            chunksJson.array.push_back(std::move(chunk));

            if (isSsml) {
                aasc_tts::Json segSils;
                segSils.kind = aasc_tts::Json::Array;
                segSils.array.reserve(seg.silences.size());
                for (const auto& s : seg.silences) {
                    aasc_tts::Json ev;
                    ev.kind = aasc_tts::Json::Object;
                    ev.object["phoneIndex"] = makeJsonInt(int64_t(s.phoneIndex));
                    ev.object["durationMs"] = makeJsonInt(int64_t(s.durationMs));
                    segSils.array.push_back(std::move(ev));
                }
                silencesJson.array.push_back(std::move(segSils));
                ratesJson.array.push_back(makeJsonDouble(seg.rateRatio));
            }
        }
        synthReq.object["chunks"] = std::move(chunksJson);
        if (isSsml) {
            synthReq.object["silences"] = std::move(silencesJson);
            synthReq.object["segmentRates"] = std::move(ratesJson);
        }

        const auto speedRatios = aasc_tts::validate(synthReq);
        const std::string wavBytes = aasc_tts::synthesize(rt->engine, synthReq, speedRatios);

        jbyteArray out = env->NewByteArray(jsize(wavBytes.size()));
        if (!out) {
            throwRuntimeException(env, "无法分配 WAV 输出缓冲");
            return nullptr;
        }
        env->SetByteArrayRegion(out, 0, jsize(wavBytes.size()),
                                reinterpret_cast<const jbyte*>(wavBytes.data()));
        return out;
    } catch (const std::exception& e) {
        LOGE("原生 TTS 合成失败: %s", e.what());
        throwRuntimeException(env, e.what());
        return nullptr;
    } catch (...) {
        LOGE("原生 TTS 合成失败: 未知异常");
        throwRuntimeException(env, "原生 TTS 合成失败");
        return nullptr;
    }
}

JNIEXPORT void JNICALL
Java_com_aasc_display_NativeTtsBridge_nativeDestroy(
    JNIEnv* /* env */,
    jobject /* thiz */,
    jlong handle
) {
    if (handle != 0) {
        auto* rt = reinterpret_cast<AascTtsRuntime*>(handle);
        delete rt;
    }
}

} // extern "C"
