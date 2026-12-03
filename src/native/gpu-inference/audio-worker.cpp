#include "audio-runtime.h"
#include <nlohmann/json.hpp>
#include <cstdio>
#include <cmath>
#include <cstring>
#include <iostream>
#include <memory>
#include <unistd.h>

using nlohmann::json;

// 标准输出只发协议；依赖库printf日志统一重定向到stderr，保留独立协议fd。
static FILE* protocol = nullptr;
static void send(const json& value) { const auto line = value.dump() + "\n"; fwrite(line.data(), 1, line.size(), protocol); fflush(protocol); }

static std::vector<float> decodeSamples(const std::string& value) {
    if (value.size() > 32 * 1024 * 1024 || value.size() % 4) throw std::runtime_error("PCM编码无效或过大");
    const std::string alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    std::vector<unsigned char> bytes;
    int bits = 0;
    uint32_t accumulator = 0;
    for (const unsigned char character : value) {
        if (character == '=') break;
        const auto digit = alphabet.find(character);
        if (digit == std::string::npos) throw std::runtime_error("PCM Base64无效");
        accumulator = (accumulator << 6) | int(digit); bits += 6;
        if (bits >= 8) { bits -= 8; bytes.push_back((accumulator >> bits) & 255); }
    }
    if (bytes.size() % sizeof(float)) throw std::runtime_error("PCM字节数无效");
    std::vector<float> result(bytes.size() / sizeof(float));
    memcpy(result.data(), bytes.data(), bytes.size());
    for (const float sample : result) if (!std::isfinite(sample)) throw std::runtime_error("PCM含非有限数值");
    return result;
}

int main() {
    protocol = fdopen(dup(STDOUT_FILENO), "w");
    dup2(STDERR_FILENO, STDOUT_FILENO);
    std::string line;
    try {
        if (!std::getline(std::cin, line)) return 1;
        const auto init = json::parse(line);
        const auto kind = init.at("kind").get<std::string>();
        const auto backend = init.at("backend").get<std::string>();
        const bool smooth = init.value("smooth", false);
        aasc_gpu::AsrRuntime asr;
        aasc_gpu::VoiceprintRuntime voiceprint;
        const bool loaded = kind == "asr"
            ? asr.load(init.at("model"), init.at("tokens"), backend, smooth)
            : voiceprint.load(init.at("model"), backend, smooth);
        if (!loaded) throw std::runtime_error("GPU模型加载失败: " + kind + " " + backend);
        send({{"type", "ready"}, {"device", kind == "asr" ? asr.device : voiceprint.device}, {"backend", backend}});
        while (std::getline(std::cin, line)) {
            json request;
            try {
                if (line.size() > 33 * 1024 * 1024) throw std::runtime_error("GPU请求过大");
                request = json::parse(line);
                const auto samples = decodeSamples(request.at("samples"));
                json result = {{"type", "result"}, {"id", request.at("id")}};
                if (kind == "asr") result["text"] = asr.recognize(samples.data(), samples.size(), request.value("language", "auto"), request.value("itn", true));
                else result["embedding"] = voiceprint.extract(samples.data(), samples.size());
                send(result);
            } catch (const std::exception& error) {
                send({{"type", "error"}, {"id", request.value("id", "")}, {"error", error.what()}});
            }
        }
    } catch (const std::exception& error) { send({{"type", "fatal"}, {"error", error.what()}}); return 1; }
    return 0;
}
