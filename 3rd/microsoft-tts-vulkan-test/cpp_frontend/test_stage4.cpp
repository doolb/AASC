#include "prosody_encoder.hpp"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <sstream>
#include <string>
#include <vector>

using namespace cpp_frontend;

namespace {

static std::u16string decodeHexU16(const std::string& hex) {
    std::u16string out;
    out.reserve(hex.size() / 4);
    auto hexVal = [](char c) -> uint16_t {
        if (c >= '0' && c <= '9') return uint16_t(c - '0');
        if (c >= 'a' && c <= 'f') return uint16_t(10 + c - 'a');
        if (c >= 'A' && c <= 'F') return uint16_t(10 + c - 'A');
        return 0;
    };
    for (size_t i = 0; i + 3 < hex.size(); i += 4) {
        uint16_t v = uint16_t((hexVal(hex[i]) << 12) | (hexVal(hex[i + 1]) << 8) |
                              (hexVal(hex[i + 2]) << 4) | hexVal(hex[i + 3]));
        out.push_back(char16_t(v));
    }
    return out;
}

static std::vector<int32_t> parseInt32List(const std::string& s) {
    std::vector<int32_t> out;
    if (s.empty()) return out;
    size_t i = 0;
    while (i < s.size()) {
        size_t j = s.find(',', i);
        if (j == std::string::npos) j = s.size();
        if (j > i) out.push_back(int32_t(std::stol(s.substr(i, j - i))));
        i = j + 1;
    }
    return out;
}

static std::vector<SilenceInsertion> parseSilenceList(const std::string& s) {
    // 格式: idx:ms,idx:ms,...
    std::vector<SilenceInsertion> out;
    if (s.empty()) return out;
    size_t i = 0;
    while (i < s.size()) {
        size_t j = s.find(',', i);
        if (j == std::string::npos) j = s.size();
        if (j > i) {
            std::string tok = s.substr(i, j - i);
            size_t col = tok.find(':');
            SilenceInsertion ins;
            ins.phoneIndex = size_t(std::stoull(tok.substr(0, col)));
            ins.durationMs = uint32_t(std::stoul(tok.substr(col + 1)));
            out.push_back(ins);
        }
        i = j + 1;
    }
    return out;
}

static std::string joinI32(const std::vector<int32_t>& v) {
    std::ostringstream oss;
    for (size_t i = 0; i < v.size(); ++i) {
        if (i) oss << ',';
        oss << v[i];
    }
    return oss.str();
}

static std::string joinSilences(const std::vector<SilenceInsertion>& v) {
    std::ostringstream oss;
    for (size_t i = 0; i < v.size(); ++i) {
        if (i) oss << ',';
        oss << v[i].phoneIndex << ':' << v[i].durationMs;
    }
    return oss.str();
}

static bool silencesEqual(const std::vector<SilenceInsertion>& a, const std::vector<SilenceInsertion>& b) {
    if (a.size() != b.size()) return false;
    for (size_t i = 0; i < a.size(); ++i) {
        if (a[i].phoneIndex != b[i].phoneIndex || a[i].durationMs != b[i].durationMs) return false;
    }
    return true;
}

static double readRssMiB() {
    std::ifstream ifs("/proc/self/status");
    std::string line;
    while (std::getline(ifs, line)) {
        if (line.rfind("VmRSS:", 0) == 0) {
            std::istringstream iss(line.substr(6));
            double kb = 0;
            iss >> kb;
            return kb / 1024.0;
        }
    }
    return 0.0;
}

static double readHwmMiB() {
    std::ifstream ifs("/proc/self/status");
    std::string line;
    while (std::getline(ifs, line)) {
        if (line.rfind("VmHWM:", 0) == 0) {
            std::istringstream iss(line.substr(6));
            double kb = 0;
            iss >> kb;
            return kb / 1024.0;
        }
    }
    return 0.0;
}

struct ExpectedSeg {
    std::vector<int32_t> phoneIds;
    std::vector<SilenceInsertion> silences;
    double rateRatio = 1.0;
};

static std::vector<ExpectedSeg> parseExpectedSegments(const std::string& field) {
    // 格式: seg1|seg2|... 每段为 phones;silences;rateRatio
    std::vector<ExpectedSeg> out;
    if (field.empty()) return out;
    size_t i = 0;
    while (i <= field.size()) {
        size_t bar = field.find('|', i);
        if (bar == std::string::npos) bar = field.size();
        std::string segStr = field.substr(i, bar - i);
        if (!segStr.empty()) {
            size_t s1 = segStr.find(';');
            size_t s2 = segStr.find(';', s1 + 1);
            ExpectedSeg seg;
            seg.phoneIds = parseInt32List(segStr.substr(0, s1));
            seg.silences = parseSilenceList(segStr.substr(s1 + 1, s2 - s1 - 1));
            seg.rateRatio = std::stod(segStr.substr(s2 + 1));
            out.push_back(std::move(seg));
        }
        if (bar == field.size()) break;
        i = bar + 1;
    }
    return out;
}

} // namespace

int main(int argc, char** argv) {
    if (argc < 3) {
        std::cerr << "用法: " << argv[0] << " <extracted_dir> <oracle_tsv>\n";
        return 2;
    }
    const std::string modelDir = argv[1];
    const std::string oraclePath = argv[2];

    const auto t0 = std::chrono::steady_clock::now();
    XiaoxiaoFrontend frontend(modelDir);
    const auto t1 = std::chrono::steady_clock::now();
    const double loadMs = std::chrono::duration<double, std::milli>(t1 - t0).count();

    std::cout << std::fixed << std::setprecision(2)
              << "[Stage4] XiaoxiaoFrontend 加载耗时: " << loadMs << " ms, "
              << "RSS=" << readRssMiB() << " MiB, HWM=" << readHwmMiB() << " MiB\n";

    std::ifstream ifs(oraclePath);
    if (!ifs) {
        std::cerr << "无法打开 oracle 文件: " << oraclePath << "\n";
        return 2;
    }

    int total = 0;
    int passed = 0;
    int failed = 0;
    std::string line;
    std::u16string benchLongText;

    while (std::getline(ifs, line)) {
        if (line.empty()) continue;
        // 格式: kind\tname\thex_utf16\texpected_segments
        size_t t1p = line.find('\t');
        size_t t2p = line.find('\t', t1p + 1);
        size_t t3p = line.find('\t', t2p + 1);
        if (t1p == std::string::npos || t2p == std::string::npos || t3p == std::string::npos) continue;

        const std::string kind = line.substr(0, t1p);
        const std::string name = line.substr(t1p + 1, t2p - t1p - 1);
        const std::u16string input = decodeHexU16(line.substr(t2p + 1, t3p - t2p - 1));
        const auto expected = parseExpectedSegments(line.substr(t3p + 1));

        if (name == "long-148") benchLongText = input;

        ++total;
        EncodedRequest req;
        try {
            req = (kind == "ssml") ? frontend.prepareSsml(input) : frontend.preparePlain(input);
        } catch (const std::exception& e) {
            ++failed;
            std::cerr << "[FAIL] " << kind << "/" << name << " 抛出异常: " << e.what() << "\n";
            continue;
        }
        const auto& actual = req.segments;

        bool ok = (actual.size() == expected.size());
        if (ok) {
            for (size_t i = 0; i < actual.size(); ++i) {
                if (actual[i].phoneIds != expected[i].phoneIds ||
                    !silencesEqual(actual[i].silences, expected[i].silences) ||
                    std::fabs(actual[i].rateRatio - expected[i].rateRatio) > 1e-6) {
                    ok = false;
                    break;
                }
            }
        }

        if (ok) {
            ++passed;
        } else {
            ++failed;
            std::cerr << "[FAIL] " << kind << "/" << name
                      << " segs actual=" << actual.size() << " expected=" << expected.size() << "\n";
            const size_t n = std::max(actual.size(), expected.size());
            for (size_t i = 0; i < n; ++i) {
                if (i >= actual.size()) {
                    std::cerr << "  seg[" << i << "] missing in actual\n";
                    continue;
                }
                if (i >= expected.size()) {
                    std::cerr << "  seg[" << i << "] extra in actual\n";
                    continue;
                }
                if (actual[i].phoneIds != expected[i].phoneIds) {
                    std::cerr << "  seg[" << i << "] phoneIds DIFF:\n"
                              << "    actual  (" << actual[i].phoneIds.size() << "): " << joinI32(actual[i].phoneIds) << "\n"
                              << "    expected(" << expected[i].phoneIds.size() << "): " << joinI32(expected[i].phoneIds) << "\n";
                }
                if (!silencesEqual(actual[i].silences, expected[i].silences)) {
                    std::cerr << "  seg[" << i << "] silences DIFF:\n"
                              << "    actual  (" << actual[i].silences.size() << "): " << joinSilences(actual[i].silences) << "\n"
                              << "    expected(" << expected[i].silences.size() << "): " << joinSilences(expected[i].silences) << "\n";
                }
                if (std::fabs(actual[i].rateRatio - expected[i].rateRatio) > 1e-6) {
                    std::cerr << "  seg[" << i << "] rateRatio DIFF: actual=" << actual[i].rateRatio
                              << " expected=" << expected[i].rateRatio << "\n";
                }
            }
        }
    }

    std::cout << "[Stage4] 用例对照结果: " << passed << "/" << total << " PASS (failed=" << failed << ")\n";

    if (!benchLongText.empty()) {
        // 预热
        (void)frontend.preparePlain(benchLongText);
        std::vector<double> times;
        for (int i = 0; i < 11; ++i) {
            const auto b0 = std::chrono::steady_clock::now();
            auto res = frontend.preparePlain(benchLongText);
            const auto b1 = std::chrono::steady_clock::now();
            (void)res;
            times.push_back(std::chrono::duration<double, std::milli>(b1 - b0).count());
        }
        std::sort(times.begin(), times.end());
        std::cout << "[Stage4] 148字长句端到端前端耗时中位数: " << times[times.size() / 2] << " ms, "
                  << "最终 RSS=" << readRssMiB() << " MiB, HWM=" << readHwmMiB() << " MiB\n";
    }

    return failed == 0 ? 0 : 1;
}
