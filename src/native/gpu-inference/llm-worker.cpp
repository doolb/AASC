#include "vision-encoder.h"
#include "vision-layout.h"
#include "qwen35_loader.h"
#include "qwen35_vk.h"
#include "tokenizer/tokenizer.hpp"
#include <nlohmann/json.hpp>
#ifdef _WIN32
#include <filesystem>
#include <io.h>
#include <fcntl.h>
#else
#include <unistd.h>
#endif
#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <fstream>
#include <iostream>
#include <memory>
#include <random>
#include <regex>
#include <unordered_map>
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
    // 优先采用 config.json 声明的 tokenizer_file；未声明时优先 tokenizer.txt（保留 </think> 等 added_tokens），再回退 tokenizer.mtok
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
    candidates.push_back(directory + "/tokenizer.txt");
    candidates.push_back(directory + "/tokenizer.mtok");
    for (const auto& candidate : candidates) {
        if (std::ifstream(candidate).good()) return candidate;
    }
    return directory + "/tokenizer.txt";
}

struct SamplerConfig {
    float penalty = 1.1f;
    float presencePenalty = 1.0f;
    float frequencyPenalty = 0.15f;
    float temperature = 0.6f;
    int topK = 20;
    float topP = 0.95f;
    int penaltyWindow = 256;
};

static SamplerConfig loadSamplerConfig(const std::string& configPath) {
    SamplerConfig cfg;
    try {
        std::ifstream cfgStream(configPath);
        if (!cfgStream.good()) return cfg;
        const auto raw = json::parse(cfgStream);
        if (raw.contains("penalty") && raw["penalty"].is_number()) cfg.penalty = raw["penalty"].get<float>();
        else if (raw.contains("repetition_penalty") && raw["repetition_penalty"].is_number()) cfg.penalty = raw["repetition_penalty"].get<float>();
        if (raw.contains("presence_penalty") && raw["presence_penalty"].is_number()) cfg.presencePenalty = raw["presence_penalty"].get<float>();
        if (raw.contains("frequency_penalty") && raw["frequency_penalty"].is_number()) cfg.frequencyPenalty = raw["frequency_penalty"].get<float>();
        if (raw.contains("temperature") && raw["temperature"].is_number()) cfg.temperature = raw["temperature"].get<float>();
        if (raw.contains("topK") && raw["topK"].is_number_integer()) cfg.topK = raw["topK"].get<int>();
        else if (raw.contains("top_k") && raw["top_k"].is_number_integer()) cfg.topK = raw["top_k"].get<int>();
        if (raw.contains("topP") && raw["topP"].is_number()) cfg.topP = raw["topP"].get<float>();
        else if (raw.contains("top_p") && raw["top_p"].is_number()) cfg.topP = raw["top_p"].get<float>();
        if (raw.contains("penalty_window") && raw["penalty_window"].is_number_integer() && raw["penalty_window"].get<int>() > 0) {
            cfg.penaltyWindow = raw["penalty_window"].get<int>();
        }
    } catch (...) {}
    return cfg;
}

static void buildPenaltyEntries(const std::vector<int>& history, const SamplerConfig& cfg,
                                std::vector<Qwen35PenaltyEntry>& out) {
    out.clear();
    const bool usePenalty = (cfg.penalty > 1.0f || cfg.presencePenalty != 0.0f || cfg.frequencyPenalty != 0.0f);
    if (!usePenalty || history.empty()) return;
    const size_t start = history.size() > static_cast<size_t>(cfg.penaltyWindow)
        ? (history.size() - static_cast<size_t>(cfg.penaltyWindow)) : 0;
    std::unordered_map<int, int> counts;
    counts.reserve(history.size() - start + 8);
    for (size_t i = start; i < history.size(); ++i) ++counts[history[i]];
    out.reserve(counts.size());
    for (const auto& kv : counts) out.push_back({kv.first, kv.second});
}

// 仅在 GPU Top-K 回读的小候选集（<=128项）上执行 Temperature + Top-P 采样，完整保留原采样语义
static int sampleFromTopK(const std::vector<Qwen35TopKCandidate>& top, const SamplerConfig& cfg, std::mt19937& rng) {
    if (top.empty()) return 0;
    if (cfg.temperature <= 1e-5f || top.size() == 1) return top[0].id;

    const float maxScore = top[0].score;
    const float invTemp = 1.0f / cfg.temperature;
    std::vector<float> probs(top.size());
    float sumP = 0.0f;
    for (size_t i = 0; i < top.size(); ++i) {
        probs[i] = std::exp((top[i].score - maxScore) * invTemp);
        sumP += probs[i];
    }
    if (sumP <= 0.0f || !std::isfinite(sumP)) return top[0].id;

    const float pLimit = (cfg.topP > 0.0f && cfg.topP < 1.0f) ? cfg.topP : 1.0f;
    float cum = 0.0f;
    size_t keep = top.size();
    for (size_t i = 0; i < top.size(); ++i) {
        probs[i] /= sumP;
        cum += probs[i];
        if (cum >= pLimit) { keep = i + 1; break; }
    }
    float keptSum = 0.0f;
    for (size_t i = 0; i < keep; ++i) keptSum += probs[i];
    std::uniform_real_distribution<float> dist(0.0f, keptSum);
    float r = dist(rng);
    float acc = 0.0f;
    for (size_t i = 0; i < keep; ++i) {
        acc += probs[i];
        if (r <= acc) return top[i].id;
    }
    return top[keep - 1].id;
}

static json profileToJson(const Qwen35ForwardProfile& p, double cpuSampleMs) {
    return {
        {"hasGpuTimestamps", p.has_gpu_timestamps},
        {"gpuComputeMs", p.has_gpu_timestamps ? p.gpu_compute_ms : -1.0},
        {"queueSubmitMs", p.queue_submit_ms},
        {"fenceWaitMs", p.fence_wait_ms},
        {"readbackMs", p.readback_ms},
        {"cpuSampleMs", cpuSampleMs},
        {"modules", {
            {"transferMs", p.transfer_gpu_ms},
            {"rmsnormMs", p.rmsnorm_ms},
            {"gemvMs", p.gemv_ms},
            {"gemmMs", p.gemm_ms},
            {"deltanetConvMs", p.deltanet_conv_ms},
            {"deltanetRecurMs", p.deltanet_recur_ms},
            {"qkRopeMs", p.qk_rope_ms},
            {"gqaAttnMs", p.gqa_attn_ms},
            {"swigluMs", p.swiglu_ms},
            {"lmHeadMs", p.lm_head_ms},
            {"sampleGpuMs", p.sample_gpu_ms}
        }}
    };
}

// 检测最近 160 个已生成 token 中是否出现高频 4-gram 模板复读（容忍中间夹杂递增数字等差异）
static bool detectRepetitionLoop(const std::vector<int>& history) {
    const size_t n = history.size();
    if (n < 32) return false;
    const size_t start = n > 160 ? (n - 160) : 0;
    const int a = history[n - 4], b = history[n - 3], c = history[n - 2], d = history[n - 1];
    int hits = 0;
    for (size_t i = start; i + 4 <= n; ++i) {
        if (history[i] == a && history[i + 1] == b && history[i + 2] == c && history[i + 3] == d) {
            if (++hits >= 6) return true;
        }
    }
    return false;
}

int main() {
#ifdef _WIN32
    _setmode(_fileno(stdin), _O_BINARY);
    protocol = _fdopen(_dup(_fileno(stdout)), "wb");
    _dup2(_fileno(stderr), _fileno(stdout));
#else
    protocol = fdopen(dup(STDOUT_FILENO), "w"); dup2(STDERR_FILENO, STDOUT_FILENO);
#endif
    if (!protocol) return 1;
    std::string line;
    try {
        if (!std::getline(std::cin, line)) return 1;
        const auto init = json::parse(line);
        const auto loadT0 = std::chrono::steady_clock::now();
#ifdef _WIN32
        // 工作目录仅在独立 worker 中修改，避免窄字符分词器打开中文绝对路径。
        const auto path = std::filesystem::u8path(init.at("configPath").get<std::string>());
        std::filesystem::current_path(path.parent_path());
        const std::string configPath = "./config.json";
#else
        const std::string configPath = init.at("configPath");
#endif
        const std::string directory = configPath.substr(0, configPath.find_last_of('/'));
        const std::string reqKernel = init.contains("kernel") && init["kernel"].is_string()
            ? init["kernel"].get<std::string>() : std::string();
        const bool defaultProfile = init.value("profileEnabled", false);

        Qwen35Model model;
        if (!model.load(directory)) throw std::runtime_error("Qwen GPU模型解析失败");
        Qwen35VkRuntime gpu;
        if (!gpu.init(model, 4096, 128, reqKernel.empty() ? nullptr : reqKernel.c_str(), defaultProfile)) {
            throw std::runtime_error(gpu.last_error().empty() ? "Qwen Vulkan初始化失败" : gpu.last_error());
        }
        const std::string tokenizerPath = resolveTokenizerPath(directory, configPath);
        std::unique_ptr<MNN::Transformer::Tokenizer> tokenizer(MNN::Transformer::Tokenizer::createTokenizer(tokenizerPath));
        if (!tokenizer) throw std::runtime_error("分词器加载失败");
        std::ifstream configFile(directory + "/llm_config.json"); const auto config = json::parse(configFile);
        tokenizer->set_chat_template(config.at("jinja").at("chat_template"), config.at("jinja").value("eos", "<|im_end|>"));
        aasc_gpu::VisionEncoder vision; vision.load(directory);
        const SamplerConfig baseSampler = loadSamplerConfig(configPath);
        std::mt19937 rng(std::random_device{}());
        const double totalLoadMs = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - loadT0).count();
        const auto& devInfo = gpu.device_info();
        send({
            {"type", "ready"},
            {"device", gpu.device_name()},
            {"localMemoryMiB", gpu.local_bytes() >> 20},
            {"allocatedDeviceMiB", gpu.allocated_device_bytes() >> 20},
            {"backend", "qwen-vulkan+vision-vulkan"},
            {"kernel", gpu.kernel_name()},
            {"requestedKernel", devInfo.requested_kernel},
            {"fallbackReason", devInfo.fallback_reason},
            {"driverVersion", devInfo.driver_version},
            {"vulkanVersion", devInfo.vulkan_version},
            {"subgroupSize", devInfo.subgroup_size},
            {"memorySummary", devInfo.memory_summary},
            {"timestampSupported", devInfo.timestamp_supported},
            {"profileEnabled", defaultProfile},
            {"modelLoadMs", totalLoadMs}
        });
        while (std::getline(std::cin, line)) {
            json request;
            try {
                request = json::parse(line);
                const int maximum = request.value("maxTokens", 4096);
                if (maximum < 1 || maximum > 131072) throw std::runtime_error("输出token预算必须为1到131072");
                const bool reqProfile = request.contains("profile") && request["profile"].is_boolean()
                    ? request["profile"].get<bool>() : defaultProfile;
                gpu.set_profiling(reqProfile);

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

                SamplerConfig reqSampler = baseSampler;
                if (!thinking && reqSampler.temperature > 0.3f) reqSampler.temperature = 0.3f;
                if (request.contains("temperature") && request["temperature"].is_number()) reqSampler.temperature = request["temperature"].get<float>();
                if (request.contains("topP") && request["topP"].is_number()) reqSampler.topP = request["topP"].get<float>();
                if (request.contains("topK") && request["topK"].is_number_integer()) reqSampler.topK = request["topK"].get<int>();
                if (request.contains("penalty") && request["penalty"].is_number()) reqSampler.penalty = request["penalty"].get<float>();
                if (request.contains("presencePenalty") && request["presencePenalty"].is_number()) reqSampler.presencePenalty = request["presencePenalty"].get<float>();
                if (request.contains("frequencyPenalty") && request["frequencyPenalty"].is_number()) reqSampler.frequencyPenalty = request["frequencyPenalty"].get<float>();

                const int effectiveTopK = (reqSampler.temperature <= 1e-5f) ? 1 : std::max(1, std::min(reqSampler.topK > 0 ? reqSampler.topK : 1, 128));
                std::mt19937 seededRng;
                std::mt19937* activeRng = &rng;
                if (request.contains("seed") && request["seed"].is_number_integer()) {
                    seededRng.seed(static_cast<uint32_t>(request["seed"].get<int64_t>()));
                    activeRng = &seededRng;
                }

                gpu.reset_state();
                if (!gpu.ensure_kv_capacity(static_cast<int>(prompt.ids.size()) + 1, 0)) {
                    throw std::runtime_error("GPU KV缓存扩容失败，显存或驱动缓冲区不足");
                }

                std::vector<Qwen35TopKCandidate> topCandidates;
                std::vector<Qwen35PenaltyEntry> penaltyEntries;
                Qwen35ForwardProfile prefillProf, decodeProf;
                double prefillCpuSampleMs = 0.0, decodeCpuSampleMs = 0.0;

                const int count = static_cast<int>(prompt.ids.size());
                const auto reqT0 = std::chrono::steady_clock::now();
                start = reqT0;
                for (int offset = 0; offset < count; offset += 128) {
                    const int length = std::min(128, count - offset);
                    const bool isLastChunk = (offset + length >= count);
                    std::vector<int> positions(3 * length);
                    for (int axis = 0; axis < 3; ++axis) for (int i = 0; i < length; ++i) positions[axis * length + i] = prompt.position[offset + i][axis];
                    const auto angles = vision.angles(positions, length);
                    std::vector<float> deepstack;
                    if (prompt.hasDeepstack) for (int layer = 0; layer < 3; ++layer)
                        deepstack.insert(deepstack.end(), prompt.deepstack[layer].begin() + offset * 1024,
                            prompt.deepstack[layer].begin() + (offset + length) * 1024);
                    const bool ok = gpu.forward_sample(
                        std::vector<int>(prompt.ids.begin() + offset, prompt.ids.begin() + offset + length),
                        offset, isLastChunk ? effectiveTopK : 1,
                        nullptr, 1.0f, 0.0f, 0.0f, topCandidates, nullptr,
                        prompt.embedding.data() + offset * 1024, angles.data(), deepstack.empty() ? nullptr : deepstack.data());
                    if (!ok) throw std::runtime_error("Qwen GPU prefill失败");
                    if (reqProfile) prefillProf.add(gpu.last_profile());
                    send({{"type", "chunk"}, {"id", request.at("id")}, {"text", ""}});
                }
                const double prefillMs = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - start).count();

                auto ts0 = reqProfile ? std::chrono::steady_clock::now() : std::chrono::steady_clock::time_point{};
                int next = sampleFromTopK(topCandidates, reqSampler, *activeRng);
                if (reqProfile) {
                    prefillCpuSampleMs += std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - ts0).count();
                }
                const double ttftMs = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - reqT0).count();

                std::vector<int> generatedIds;
                generatedIds.reserve(std::min(maximum, 4096));
                Chunks chunks; chunks.id = request.at("id");
                if (thinking) chunks.sputn("<think>\n", 8);
                start = std::chrono::steady_clock::now();
                int generated = 0;
                bool closedThink = !thinking;
                bool brokeThinkLoop = false;
                auto advanceOneToken = [&](int tok) -> int {
                    std::vector<float> decodeAngles;
                    if (prompt.images) {
                        const int position = prompt.nextPosition + generated - 1;
                        decodeAngles = vision.angles({position, position, position}, 1);
                    }
                    const int decodePos = count + generated - 1;
                    if (decodePos + 1 > gpu.max_seq() && !gpu.ensure_kv_capacity(decodePos + 1, decodePos)) {
                        throw std::runtime_error("GPU KV缓存扩容失败，显存或驱动缓冲区不足");
                    }
                    buildPenaltyEntries(generatedIds, reqSampler, penaltyEntries);
                    const bool ok = gpu.forward_sample(
                        {tok}, decodePos, effectiveTopK,
                        &penaltyEntries, reqSampler.penalty, reqSampler.presencePenalty, reqSampler.frequencyPenalty,
                        topCandidates, nullptr, nullptr, decodeAngles.empty() ? nullptr : decodeAngles.data());
                    if (!ok) throw std::runtime_error("Qwen GPU decode失败");
                    if (reqProfile) decodeProf.add(gpu.last_profile());
                    auto ds0 = reqProfile ? std::chrono::steady_clock::now() : std::chrono::steady_clock::time_point{};
                    const int sampled = sampleFromTopK(topCandidates, reqSampler, *activeRng);
                    if (reqProfile) {
                        decodeCpuSampleMs += std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - ds0).count();
                    }
                    return sampled;
                };
                while (generated < maximum && !tokenizer->is_stop(next)) {
                    generatedIds.push_back(next);
                    if (next == 248069) closedThink = true;
                    const auto value = tokenizer->decode(next); chunks.sputn(value.data(), value.size()); ++generated;
                    if (generated == maximum || count + generated >= 262144) break;
                    // 检测到高频模板复读时触发熔断：思考中注入 </think>\n\n 收束，正文内直接停止
                    if (detectRepetitionLoop(generatedIds)) {
                        if (!closedThink && !brokeThinkLoop) {
                            brokeThinkLoop = true;
                            closedThink = true;
                            next = advanceOneToken(next);
                            const auto closeTokens = tokenizer->encode("</think>\n\n");
                            for (const int ct : closeTokens) {
                                if (generated >= maximum || count + generated >= 262144) break;
                                generatedIds.push_back(ct);
                                const auto cv = tokenizer->decode(ct); chunks.sputn(cv.data(), cv.size()); ++generated;
                                next = advanceOneToken(ct);
                            }
                            continue;
                        }
                        break;
                    }
                    // KV 缓存按 token 数寻址；图片后的旋转位置按多模态坐标继续。
                    next = advanceOneToken(next);
                }
                chunks.flushComplete();
                const double decodeMs = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - start).count();
                const int decodeSteps = std::max(generated - 1, 0);
                json metrics = {
                    {"kernel", gpu.kernel_name()},
                    {"requestedKernel", devInfo.requested_kernel},
                    {"fallbackReason", devInfo.fallback_reason},
                    {"visionMs", prompt.images ? visionMs : 0},
                    {"prefillMs", prefillMs},
                    {"decodeMs", decodeMs},
                    {"ttftMs", ttftMs},
                    {"avgTokenMs", generated > 0 ? (decodeMs / generated) : 0.0},
                    {"decodeSteps", decodeSteps},
                    {"allocatedDeviceMiB", gpu.allocated_device_bytes() >> 20},
                    {"images", prompt.images},
                    {"imageGrids", prompt.imageGrids},
                    {"nextPosition", prompt.nextPosition}
                };
                if (reqProfile) {
                    metrics["profile"] = {
                        {"device", gpu.device_name()},
                        {"driverVersion", devInfo.driver_version},
                        {"vulkanVersion", devInfo.vulkan_version},
                        {"subgroupSize", devInfo.subgroup_size},
                        {"localMemoryMiB", gpu.local_bytes() >> 20},
                        {"allocatedDeviceMiB", gpu.allocated_device_bytes() >> 20},
                        {"memorySummary", devInfo.memory_summary},
                        {"modelLoadMs", totalLoadMs},
                        {"prefill", profileToJson(prefillProf, prefillCpuSampleMs)},
                        {"decode", profileToJson(decodeProf, decodeCpuSampleMs)}
                    };
                }
                send({{"type", "result"}, {"id", request.at("id")}, {"text", chunks.text},
                    {"usage", {{"prompt_tokens", count}, {"completion_tokens", generated}, {"total_tokens", count + generated}}},
                    {"metrics", metrics}});
            } catch (const std::exception& failure) { send({{"type", "error"}, {"id", request.value("id", "")}, {"error", failure.what()}}); }
        }
    } catch (const std::exception& failure) { send({{"type", "fatal"}, {"error", failure.what()}}); return 1; }
    return 0;
}
