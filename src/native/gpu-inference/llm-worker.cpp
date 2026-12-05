#include "vision-encoder.h"
#include "vision-layout.h"
#include "qwen35_loader.h"
#include "qwen35_vk.h"
#include "tokenizer/tokenizer.hpp"
#include <nlohmann/json.hpp>
#include <unistd.h>
#include <cstdio>
#include <iostream>
#include <memory>
#include <fstream>
#include <regex>
#include <chrono>
#include <array>
using nlohmann::json;
namespace {
FILE* protocol;
void send(const json& value) { const auto line = value.dump() + "\n"; fwrite(line.data(), 1, line.size(), protocol); fflush(protocol); }
// 分词器可能分开返回一个汉字的字节；凑齐UTF-8后才输出JSON，避免流式乱码。
class Chunks : public std::streambuf {
public:
    std::string id, text, pending;
    void flushComplete() {
        size_t complete = 0, offset = 0;
        while (offset < pending.size()) {
            const auto byte = static_cast<unsigned char>(pending[offset]);
            const size_t length = byte < 0x80 ? 1 : byte < 0xe0 ? 2 : byte < 0xf0 ? 3 : 4;
            if (offset + length > pending.size()) break;
            offset += length; complete = offset;
        }
        if (complete) { auto chunk = pending.substr(0, complete); pending.erase(0, complete); text += chunk; send({{"type", "chunk"}, {"id", id}, {"text", chunk}}); }
    }
    std::streamsize xsputn(const char* input, std::streamsize count) override { pending.append(input, count); flushComplete(); return count; }
    int overflow(int character) override { if (character != EOF) { pending.push_back(char(character)); flushComplete(); } return character; }
};
}

struct Prompt {
    std::vector<int> ids;
    std::vector<float> embedding;
    std::array<std::vector<float>, 3> deepstack;
    std::vector<std::array<int, 3>> position;
    std::vector<std::array<int, 2>> imageGrids;
    int nextPosition = 0;
    bool images = false;
    bool hasDeepstack = false;
};
static Prompt preparePrompt(const std::string& text, Qwen35Model& model,
                             MNN::Transformer::Tokenizer& tokenizer, aasc_gpu::VisionEncoder& vision) {
    Prompt prompt;
    int nextPosition = 0;
    auto append = [&](int token, const float* embedding, const float* deep, int imageIndex, int imageCount,
                      const std::array<int, 3>& position) {
        prompt.ids.push_back(token); prompt.position.push_back(position);
        const auto offset = prompt.embedding.size(); prompt.embedding.resize(offset + 1024);
        if (embedding) std::copy(embedding, embedding + 1024, prompt.embedding.data() + offset);
        else model.embed_token(token, prompt.embedding.data() + offset);
        for (int layer = 0; layer < 3; ++layer) {
            prompt.deepstack[layer].resize(offset + 1024, 0);
            if (deep) std::copy(deep + (layer * imageCount + imageIndex) * 1024,
                deep + (layer * imageCount + imageIndex + 1) * 1024, prompt.deepstack[layer].data() + offset);
        }
        if (prompt.ids.size() > 262144) throw std::runtime_error("输入超过262144 token上下文");
    };
    auto appendText = [&](const std::string& value) {
        for (const auto token : tokenizer.encode(value)) {
            append(token, nullptr, nullptr, 0, 0, {nextPosition, nextPosition, nextPosition}); ++nextPosition;
        }
    };
    const std::regex imagePattern("<img>([^<]+)</img>");
    std::sregex_iterator cursor(text.begin(), text.end(), imagePattern), end;
    size_t offset = 0;
    for (; cursor != end; ++cursor) {
        const auto& match = *cursor;
        appendText(text.substr(offset, match.position() - offset));
        auto features = vision.encode(match[1].str()); prompt.images = true;
        prompt.imageGrids.push_back({features.width, features.height});
        prompt.hasDeepstack = prompt.hasDeepstack || !features.deepstack.empty();
        append(248053, nullptr, nullptr, 0, 0, {nextPosition, nextPosition, nextPosition}); ++nextPosition;
        const int count = features.height * features.width;
        for (int index = 0; index < count; ++index) {
            append(248056, features.embedding.data() + index * 1024, features.deepstack.empty() ? nullptr : features.deepstack.data(), index, count,
                {nextPosition, nextPosition + index / features.width, nextPosition + index % features.width});
        }
        nextPosition = aasc_gpu::advanceVisionPosition(nextPosition, {features.width, features.height});
        append(248054, nullptr, nullptr, 0, 0, {nextPosition, nextPosition, nextPosition}); ++nextPosition;
        offset = match.position() + match.length();
    }
    appendText(text.substr(offset)); prompt.nextPosition = nextPosition; return prompt;
}
static std::string resolveTokenizerPath(const std::string& directory, const std::string& configPath) {
    // 优先采用 config.json 声明的 tokenizer_file，缺失时依次回退 tokenizer.mtok 与 tokenizer.txt
    std::vector<std::string> candidates;
    try {
        std::ifstream cfgStream(configPath);
        if (cfgStream.good()) {
            const auto cfg = json::parse(cfgStream);
            const std::string declared = cfg.value("tokenizer_file", std::string());
            if (!declared.empty() && declared.find('/') == std::string::npos && declared.find("..") == std::string::npos) {
                candidates.push_back(directory + "/" + declared);
            }
        }
    } catch (...) {}
    candidates.push_back(directory + "/tokenizer.mtok");
    candidates.push_back(directory + "/tokenizer.txt");
    for (const auto& candidate : candidates) {
        if (access(candidate.c_str(), R_OK) == 0) return candidate;
    }
    return directory + "/tokenizer.txt";
}
int main() {
    protocol = fdopen(dup(STDOUT_FILENO), "w"); dup2(STDERR_FILENO, STDOUT_FILENO);
    std::string line;
    try {
        if (!std::getline(std::cin, line)) return 1;
        const auto init = json::parse(line);
        const std::string configPath = init.at("configPath");
        const std::string directory = configPath.substr(0, configPath.find_last_of('/'));
        Qwen35Model model;
        if (!model.load(directory)) throw std::runtime_error("Qwen GPU模型解析失败");
        Qwen35VkRuntime gpu;
        if (!gpu.init(model, 4096, 128)) throw std::runtime_error("Qwen Vulkan初始化失败");
        const std::string tokenizerPath = resolveTokenizerPath(directory, configPath);
        std::unique_ptr<MNN::Transformer::Tokenizer> tokenizer(MNN::Transformer::Tokenizer::createTokenizer(tokenizerPath));
        if (!tokenizer) throw std::runtime_error("分词器加载失败");
        std::ifstream configFile(directory + "/llm_config.json"); const auto config = json::parse(configFile);
        tokenizer->set_chat_template(config.at("jinja").at("chat_template"), config.at("jinja").value("eos", "<|im_end|>"));
        aasc_gpu::VisionEncoder vision; vision.load(directory);
        send({{"type", "ready"}, {"device", gpu.device_name()}, {"backend", "qwen-vulkan+vision-vulkan"}, {"kernel", gpu.kernel_name()}});
        while (std::getline(std::cin, line)) {
            json request;
            try {
                request = json::parse(line);
                const int maximum = request.value("maxTokens", 1024);
                if (maximum < 1 || maximum > 131072) throw std::runtime_error("输出token预算必须为1到131072");
                MNN::Transformer::ChatMessages messages;
                for (const auto& message : request.at("messages")) messages.emplace_back(message.at("role"), message.at("content"));
                const bool thinking = request.value("thinking", true);
                tokenizer->set_chat_template_context(json({{"enable_thinking", thinking}}).dump());
                std::string text = tokenizer->apply_chat_template(messages);
                if (!thinking && text.size() >= 8 && text.substr(text.size() - 8) == "<think>\n") text += "</think>\n\n";
                auto start = std::chrono::steady_clock::now();
                auto prompt = preparePrompt(text, model, *tokenizer, vision);
                if (prompt.ids.empty() || prompt.ids.size() > 262144) throw std::runtime_error("输入超过262144 token上下文");
                const double visionMs = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - start).count();
                gpu.reset_state();
                if (!gpu.ensure_kv_capacity(static_cast<int>(prompt.ids.size()) + 1, 0)) {
                    throw std::runtime_error("GPU KV缓存扩容失败，显存或驱动缓冲区不足");
                }
                int next = -1;
                const int count = prompt.ids.size();
                start = std::chrono::steady_clock::now();
                for (int offset = 0; offset < count; offset += 128) {
                    const int length = std::min(128, count - offset);
                    std::vector<int> positions(3 * length);
                    for (int axis = 0; axis < 3; ++axis) for (int i = 0; i < length; ++i) positions[axis * length + i] = prompt.position[offset + i][axis];
                    const auto angles = vision.angles(positions, length);
                    std::vector<float> deepstack;
                    if (prompt.hasDeepstack) for (int layer = 0; layer < 3; ++layer)
                        deepstack.insert(deepstack.end(), prompt.deepstack[layer].begin() + offset * 1024,
                            prompt.deepstack[layer].begin() + (offset + length) * 1024);
                    next = gpu.forward(std::vector<int>(prompt.ids.begin() + offset, prompt.ids.begin() + offset + length), offset, nullptr,
                        prompt.embedding.data() + offset * 1024, angles.data(), deepstack.empty() ? nullptr : deepstack.data());
                    if (next < 0) throw std::runtime_error("Qwen GPU prefill失败");
                    send({{"type", "chunk"}, {"id", request.at("id")}, {"text", ""}});
                }
                const double prefillMs = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - start).count();
                Chunks chunks; chunks.id = request.at("id");
                if (thinking) chunks.sputn("<think>\n", 8);
                start = std::chrono::steady_clock::now();
                int generated = 0;
                while (generated < maximum && !tokenizer->is_stop(next)) {
                    const auto value = tokenizer->decode(next); chunks.sputn(value.data(), value.size()); ++generated;
                    if (generated == maximum || count + generated >= 262144) break;
                    // KV 缓存按 token 数寻址；图片后的旋转位置按多模态坐标继续。
                    std::vector<float> decodeAngles;
                    if (prompt.images) {
                        const int position = prompt.nextPosition + generated - 1;
                        decodeAngles = vision.angles({position, position, position}, 1);
                    }
                    const int decodePos = count + generated - 1;
                    if (decodePos + 1 > gpu.max_seq() && !gpu.ensure_kv_capacity(decodePos + 1, decodePos)) {
                        throw std::runtime_error("GPU KV缓存扩容失败，显存或驱动缓冲区不足");
                    }
                    next = gpu.forward({next}, decodePos, nullptr, nullptr,
                        decodeAngles.empty() ? nullptr : decodeAngles.data());
                    if (next < 0) throw std::runtime_error("Qwen GPU decode失败");
                }
                chunks.flushComplete();
                const double decodeMs = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - start).count();
                send({{"type", "result"}, {"id", request.at("id")}, {"text", chunks.text},
                    {"usage", {{"prompt_tokens", count}, {"completion_tokens", generated}, {"total_tokens", count + generated}}},
                    {"metrics", {{"kernel", gpu.kernel_name()}, {"visionMs", prompt.images ? visionMs : 0}, {"prefillMs", prefillMs}, {"decodeMs", decodeMs}, {"images", prompt.images}, {"imageGrids", prompt.imageGrids}, {"nextPosition", prompt.nextPosition}}}});
            } catch (const std::exception& failure) { send({{"type", "error"}, {"id", request.value("id", "")}, {"error", failure.what()}}); }
        }
    } catch (const std::exception& failure) { send({{"type", "fatal"}, {"error", failure.what()}}); return 1; }
    return 0;
}
