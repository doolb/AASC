// 纯 C++17 JSON 行协议入口。推理、变速和 WAV 封装都在同一个进程内完成。
#include "aasc_tts_engine.hpp"
using namespace aasc_tts;

// 无需模型的独立数值自测。标量逐对参照覆盖正负溢出、奇数 K、非零零点，
// 同一入口可在 PC、NDK 或不启用 SSSE3 的构建上执行。
static int selfTest() {
    try {
        uint32_t random = 7;
        size_t checked = 0;
        for (int k : {1, 2, 3, 5, 32, 257}) for (int columns : {1, 3, 19}) {
            std::vector<float> weights(k * columns);
            for (int j = 0; j < k; ++j) for (int c = 0; c < columns; ++c) {
                random = random * 1664525u + 1013904223u;
                weights[j * columns + c] = c % 3 == 0 ? 127 : c % 3 == 1 ? -128 : int(random % 256) - 128;
            }
            QMatrix matrix(weights.data(), k, columns);
            std::vector<uint8_t> input(11 * k);
            for (auto &value : input) {
                random = random * 1664525u + 1013904223u;
                value = random % 256;
            }
            for (int az : {0, 37, 255}) for (int bz : {-5, 0, 7}) for (bool saturate : {false, true}) {
                std::vector<int32_t> actual;
                matrix.multiply(input.data(), 11, az, bz, saturate, actual);
                for (int row = 0; row < 11; ++row) for (int c = 0; c < columns; ++c) {
                    int32_t expected = 0;
                    for (int j = 0; j < k; j += 2) {
                        int pair = int(input[row * k + j]) * int(weights[j * columns + c]);
                        if (j + 1 < k) pair += int(input[row * k + j + 1]) * int(weights[(j + 1) * columns + c]);
                        expected += saturate ? std::clamp(pair, -32768, 32767) : pair;
                    }
                    for (int j = 0; j < k; ++j)
                        expected -= az * int(weights[j * columns + c]) + bz * int(input[row * k + j]) - az * bz;
                    require(actual[row * columns + c] == expected);
                    ++checked;
                }
            }
        }
        const float source[] = {0.f, .5f, 1.5f, 2.5f, 254.5f, 255.f};
        const auto quantized = quantize(source, 6);
        require(quantized.scale == 1.f && quantized.zero == 0 &&
                quantized.data == std::vector<uint8_t>({0, 0, 2, 2, 254, 255}));
        for (int j = -100; j <= 100; ++j) {
            float x = j / 10.f;
            require(std::abs(sigmoid(x) - 1.f / (1.f + std::exp(-x))) < 3e-7f);
            require(std::abs(tanhApprox(x) - std::tanh(x)) < 3e-7f);
        }
        auto audio = wav({0, 32767, -32768});
        require(audio.size() == 52 && uint8_t(audio[16]) == 18 && audio.substr(38, 4) == "data");
        std::vector<int16_t> silence(1000, 0);
        auto fast = sonicRate(silence, 1.2f);
        require(fast.size() == 833 && std::all_of(fast.begin(), fast.end(), [](int16_t n) { return n == 0; }));
        std::cout << "{\"type\":\"self-test\",\"passed\":true,\"integerValues\":" << checked << "}" << std::endl;
        return 0;
    } catch (...) {
        std::cout << "{\"type\":\"self-test\",\"passed\":false}" << std::endl;
        return 1;
    }
}

int main(int argc, char **argv) {
    if (argc == 2 && std::string(argv[1]) == "--self-test") return selfTest();
    std::ios::sync_with_stdio(false);
    std::unique_ptr<AascTtsEngine> engine;
    try {
        const char *dir = std::getenv("TTS_CPU_BUNDLE_DIR");
        if (!dir || !*dir) dir = "3rd/tts-server/models/pure-cpp";
        std::string flag = std::getenv("TTS_CPU_WIN_SATURATE") ? std::getenv("TTS_CPU_WIN_SATURATE") : "1";
        auto first = flag.find_first_not_of(" \t\r\n"), last = flag.find_last_not_of(" \t\r\n");
        flag = first == std::string::npos ? "" : flag.substr(first, last - first + 1);
        std::transform(flag.begin(), flag.end(), flag.begin(), [](unsigned char c) { return std::tolower(c); });
        engine = std::make_unique<AascTtsEngine>(dir, flag != "0" && flag != "false" && flag != "off");
    } catch (...) {
        std::cout << "{\"type\":\"fatal\",\"error\":\"CPU 初始化失败，请检查预解密模型包与运行依赖\"}" << std::endl;
        return 1;
    }
    std::cout << "{\"type\":\"ready\"}" << std::endl;
    while (true) {
        // 有界逐行读取，包含换行计数，与 Python readline(limit+1) 的退出边界一致。
        std::string line;
        char c;
        while (std::cin.get(c)) {
            line += c;
            if (line.size() > 256 * 1024) return 1;
            if (c == '\n') break;
        }
        if (line.empty()) return 0;
        Json request;
        try {
            request = Parser{line}.parse();
            auto speed = validate(request);
            auto audio = synthesize(*engine, request, speed);
            std::cout << "{\"id\":" << quote(request["id"].s()) << ",\"audio\":" << quote(base64(audio)) << "}"
                      << std::endl;
        } catch (...) {
            std::string id = request.kind == Json::Object ? dump(request["id"]) : "null";
            std::cout << "{\"id\":" << id << ",\"error\":\"CPU 合成失败\"}" << std::endl;
            return 1;
        }
    }
}
