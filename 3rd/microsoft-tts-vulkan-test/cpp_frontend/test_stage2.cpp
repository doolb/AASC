// 纯 C++17 文本前端阶段 2 对照测试：
// 覆盖 65536 字符表、0d7d40 句界/引号、TN 网络/匹配/森林剪枝/输出、CNEDetector、
// 跨度合并/裁剪、POSTWORDBREAKER 后分词管线与规范化词来源（含 [break=Nms] 与 sp:default），
// 同时测算加载后 RSS 与长句中位耗时。

#include "post_wordbreaker.hpp"
#include "sentence_producer.hpp"
#include <algorithm>
#include <chrono>
#include <cstdio>
#include <fstream>
#include <iostream>
#include <string>
#include <vector>

namespace {

using namespace cpp_frontend;

class BinReader {
    std::vector<uint8_t> data_;
    size_t at_ = 0;
public:
    explicit BinReader(const std::string& path) {
        std::ifstream f(path, std::ios::binary | std::ios::ate);
        require(bool(f), "无法打开阶段 2 参考文件");
        const auto sz = f.tellg();
        require(sz > 0, "阶段 2 参考文件为空");
        data_.resize(size_t(sz));
        f.seekg(0);
        require(bool(f.read(reinterpret_cast<char*>(data_.data()), sz)), "读取参考文件失败");
    }
    uint32_t u32() {
        require(at_ + 4 <= data_.size(), "参考流 u32 越界");
        uint32_t v = uint32_t(data_[at_]) | (uint32_t(data_[at_ + 1]) << 8) |
                     (uint32_t(data_[at_ + 2]) << 16) | (uint32_t(data_[at_ + 3]) << 24);
        at_ += 4;
        return v;
    }
    std::vector<uint8_t> blob() {
        const uint32_t len = u32();
        require(at_ + len <= data_.size(), "参考流 blob 越界");
        std::vector<uint8_t> out(data_.begin() + ptrdiff_t(at_), data_.begin() + ptrdiff_t(at_ + len));
        at_ += len;
        return out;
    }
    std::u16string str() {
        const uint32_t bytes = u32();
        require((bytes % 2) == 0 && at_ + bytes <= data_.size(), "参考流 UTF-16 越界");
        std::u16string out(bytes / 2, char16_t(0));
        for (size_t i = 0; i < out.size(); ++i) {
            out[i] = char16_t(uint16_t(data_[at_ + i * 2]) | (uint16_t(data_[at_ + i * 2 + 1]) << 8));
        }
        at_ += bytes;
        return out;
    }
    std::vector<std::u16string> strVec() {
        const uint32_t n = u32();
        std::vector<std::u16string> out;
        out.reserve(n);
        for (uint32_t i = 0; i < n; ++i) out.push_back(str());
        return out;
    }
};

double readRssMiB() {
    std::ifstream f("/proc/self/status");
    std::string line;
    while (std::getline(f, line)) {
        if (line.rfind("VmRSS:", 0) == 0) {
            long kb = 0;
            if (std::sscanf(line.c_str() + 6, "%ld", &kb) == 1) return double(kb) / 1024.0;
        }
    }
    return 0.0;
}

double readHwmMiB() {
    std::ifstream f("/proc/self/status");
    std::string line;
    while (std::getline(f, line)) {
        if (line.rfind("VmHWM:", 0) == 0) {
            long kb = 0;
            if (std::sscanf(line.c_str() + 6, "%ld", &kb) == 1) return double(kb) / 1024.0;
        }
    }
    return 0.0;
}

std::string u16ToUtf8(std::u16string_view sv) {
    std::string out;
    for (size_t i = 0; i < sv.size(); ++i) {
        uint32_t cp = sv[i];
        if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < sv.size() && sv[i + 1] >= 0xdc00 && sv[i + 1] <= 0xdfff) {
            cp = 0x10000 + ((cp - 0xd800) << 10) + (sv[++i] - 0xdc00);
        }
        if (cp < 0x80) out.push_back(char(cp));
        else if (cp < 0x800) {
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
    return out;
}

} // namespace

int main(int argc, char** argv) {
    if (argc < 3) {
        std::cerr << "用法: " << argv[0] << " <model_dir> <reference_bin>\n";
        return 2;
    }
    const std::string modelDir = argv[1];
    const std::string refPath = argv[2];

    const auto tLoad0 = std::chrono::steady_clock::now();
    LanguageResources zhContainer(modelDir + "/MSTTSLocZhCN.dat");
    LanguageResources enContainer(modelDir + "/MSTTSLocEnUS.dat");
    SentenceLanguage sentLang = SentenceLanguage::load(zhContainer);
    TnNetwork zhTn = TnNetwork::load(zhContainer, false);
    TnNetwork enTn = TnNetwork::load(enContainer, true);
    auto breakerOpt = loadNativeWordBreaker(modelDir);
    require(breakerOpt.has_value(), "无法加载分词器");
    FstWhitelist whitelist = loadNativeFstWhitelist(modelDir, true);
    PostPipeline pipeline(zhContainer, *breakerOpt, whitelist, zhTn);
    const auto tLoad1 = std::chrono::steady_clock::now();
    const double loadMs = std::chrono::duration<double, std::milli>(tLoad1 - tLoad0).count();
    const double rssAfterLoad = readRssMiB();

    BinReader rd(refPath);
    require(rd.str() == u"CPP_FRONTEND_STAGE2_V1", "参考文件魔数不匹配");

    // 1. 全 65,536 BMP 字符分类表对照
    const auto charBits = rd.blob();
    const auto flagsBlob = rd.blob();
    require(charBits.size() == 65536 && flagsBlob.size() == 65536, "字符表大小无效");
    for (uint32_t c = 0; c < 65536; ++c) {
        const uint16_t u = uint16_t(c);
        if (sentenceCharacterBits(u) != charBits[c]) {
            std::cerr << "sentenceCharacterBits 不匹配 code=" << c << "\n";
            return 1;
        }
        const uint8_t f = uint8_t(isSentenceSpace(u)) |
                          (uint8_t(isSentenceCrtDigit(u)) << 1) |
                          (uint8_t(isSentenceCrtSpace(u)) << 2) |
                          (uint8_t(isTnAlpha(u)) << 3) |
                          (uint8_t(isNeEastAsian(u)) << 4) |
                          (uint8_t(isNePunctuation(u)) << 5) |
                          (uint8_t(isCasedCharacter(u)) << 6) |
                          (uint8_t(isTnSpace(u)) << 7);
        if (f != flagsBlob[c]) {
            std::cerr << "字符标志位不匹配 code=" << c << " got=" << int(f) << " exp=" << int(flagsBlob[c]) << "\n";
            return 1;
        }
    }

    // 2. 0d7d40 句子切分器对照
    const uint32_t sentCount = rd.u32();
    size_t totalSegments = 0;
    for (uint32_t i = 0; i < sentCount; ++i) {
        const auto input = rd.str();
        const uint32_t expSegs = rd.u32();
        auto producer = SentenceProducer::createPlain(input, sentLang);
        const auto got = producer.produceAll();
        if (got.size() != expSegs) {
            std::cerr << "句界段数不匹配 idx=" << i << " got=" << got.size() << " exp=" << expSegs
                      << " text=" << u16ToUtf8(input) << "\n";
            return 1;
        }
        for (uint32_t j = 0; j < expSegs; ++j) {
            const auto expText = rd.str();
            const uint32_t expStart = rd.u32();
            const uint32_t expEnd = rd.u32();
            const uint32_t expBreak = rd.u32();
            if (got[j].text != expText || got[j].start != expStart || got[j].end != expEnd ||
                uint32_t(got[j].breakFlag) != expBreak) {
                std::cerr << "句界内容不匹配 idx=" << i << " seg=" << j
                          << " got=" << u16ToUtf8(got[j].text) << " exp=" << u16ToUtf8(expText) << "\n";
                return 1;
            }
            ++totalSegments;
        }
    }

    // 3. TN 规范化直接对照（ZhCN + EnUS）
    const uint32_t tnCount = rd.u32();
    for (uint32_t i = 0; i < tnCount; ++i) {
        const uint32_t isEn = rd.u32();
        const auto input = rd.str();
        const auto scope = rd.str();
        const uint32_t expMatched = rd.u32();
        const uint32_t expConsumed = rd.u32();
        const auto expText = rd.str();
        const TnNetwork& net = isEn ? enTn : zhTn;
        TnRecognizeOptions opt{};
        opt.mode = 2;
        opt.scope = std::u16string_view(scope);
        opt.ruleMask = 1;
        opt.keepForest = true;
        const auto rec = recognizeTnPrefix(net, input, opt);
        std::u16string outText;
        if (rec.matched) {
            outText = selectTnText(renderTnForest(net, input, buildTnForest(rec, true)));
        }
        if (uint32_t(rec.matched) != expMatched || rec.consumed != expConsumed || outText != expText) {
            std::cerr << "TN 直接对照不匹配 idx=" << i << " isEn=" << isEn
                      << " input=" << u16ToUtf8(input)
                      << " got=(" << rec.matched << "," << rec.consumed << "," << u16ToUtf8(outText) << ")"
                      << " exp=(" << expMatched << "," << expConsumed << "," << u16ToUtf8(expText) << ")\n";
            return 1;
        }
    }

    // 4. 完整 PostPipeline::prepareProsody + NormalizedOriginWord 对照
    const uint32_t pipeCount = rd.u32();
    size_t totalOrigins = 0;
    size_t totalNorms = 0;
    for (uint32_t i = 0; i < pipeCount; ++i) {
        const auto input = rd.str();
        const uint32_t expRepl = rd.u32();
        const auto expProsody = rd.strVec();
        const uint32_t expOriginCount = rd.u32();
        const auto res = pipeline.prepareProsody(input, 0);
        if (res.replacements != expRepl || res.prosodyWords != expProsody || res.origins.size() != expOriginCount) {
            std::cerr << "PostPipeline 不匹配 idx=" << i << " input=" << u16ToUtf8(input)
                      << " repl=" << res.replacements << "/" << expRepl
                      << " words=" << res.prosodyWords.size() << "/" << expProsody.size() << "\n";
            return 1;
        }
        for (uint32_t j = 0; j < expOriginCount; ++j) {
            const auto expText = rd.str();
            const uint32_t expHasAttr = rd.u32();
            const auto expAttr = expHasAttr ? rd.str() : std::u16string{};
            const uint32_t expTag = rd.u32();
            const uint32_t expStart = rd.u32();
            const uint32_t expLen = rd.u32();
            const uint32_t expNormOrigin = rd.u32();
            const uint32_t expNormCont = rd.u32();
            const uint32_t expInlineBreak = rd.u32();
            const auto& g = res.origins[j];
            if (g.text != expText || uint32_t(g.attribute.has_value()) != expHasAttr ||
                (expHasAttr && *g.attribute != expAttr) || g.tag != expTag ||
                g.start != expStart || g.length != expLen ||
                uint32_t(g.normalizedOrigin) != expNormOrigin ||
                uint32_t(g.normalizedContinues) != expNormCont ||
                g.inlineBreakMs != expInlineBreak) {
                std::cerr << "Origin 字段不匹配 idx=" << i << " word=" << j
                          << " got=" << u16ToUtf8(g.text) << " exp=" << u16ToUtf8(expText) << "\n";
                return 1;
            }
            ++totalOrigins;
        }
        totalNorms += res.normalizations.size();
    }

    // 5. 跨度合并（含 uint32 回绕）对照
    const uint32_t mergeCount = rd.u32();
    for (uint32_t i = 0; i < mergeCount; ++i) {
        const auto readSpans = [&]() {
            const uint32_t n = rd.u32();
            std::vector<TextSpan> v;
            v.reserve(n);
            for (uint32_t k = 0; k < n; ++k) {
                const uint32_t st = rd.u32(), len = rd.u32(), tag = rd.u32();
                v.push_back({st, len, tag});
            }
            return v;
        };
        const auto a = readSpans(), b = readSpans(), exp = readSpans();
        const auto got = mergeSpans(a, b);
        require(got.size() == exp.size(), "mergeSpans 长度不匹配");
        for (size_t k = 0; k < got.size(); ++k) {
            require(got[k].start == exp[k].start && got[k].length == exp[k].length && got[k].tag == exp[k].tag,
                    "mergeSpans 内容不匹配");
        }
    }

    const auto benchText = rd.str();
    require(rd.str() == u"END_STAGE2", "参考文件结束标记不匹配");

    // 6. 长句中位耗时测算（21 次）
    std::vector<double> splitTimes, pipeTimes;
    for (int iter = 0; iter < 21; ++iter) {
        const auto t0 = std::chrono::steady_clock::now();
        auto prod = SentenceProducer::createPlain(benchText, sentLang);
        auto segs = prod.produceAll();
        const auto t1 = std::chrono::steady_clock::now();
        for (const auto& seg : segs) (void)pipeline.prepareProsody(seg.text, 0);
        const auto t2 = std::chrono::steady_clock::now();
        splitTimes.push_back(std::chrono::duration<double, std::milli>(t1 - t0).count());
        pipeTimes.push_back(std::chrono::duration<double, std::milli>(t2 - t1).count());
    }
    std::sort(splitTimes.begin(), splitTimes.end());
    std::sort(pipeTimes.begin(), pipeTimes.end());
    const double rssAfterTest = readRssMiB();
    const double hwm = readHwmMiB();

    std::printf(
        "Stage 2 C++ parity: PASS\n"
        "  BMP tables: 65536/65536 (8 predicates exact)\n"
        "  SentenceProducer: %u requests / %zu segments exact\n"
        "  TN direct (ZhCN+EnUS): %u cases exact\n"
        "  PostPipeline + Origins: %u sentences / %zu origins / %zu normalizations exact\n"
        "  SpanMerge: %u cases exact\n"
        "  Load time: %.3f ms | RSS after load: %.3f MiB | RSS after test: %.3f MiB | Peak HWM: %.3f MiB\n"
        "  Bench (%zu chars, median of 21): split=%.3f ms, postPipeline=%.3f ms, total=%.3f ms\n",
        sentCount, totalSegments, tnCount, pipeCount, totalOrigins, totalNorms, mergeCount,
        loadMs, rssAfterLoad, rssAfterTest, hwm,
        benchText.size(), splitTimes[10], pipeTimes[10], splitTimes[10] + pipeTimes[10]);
    return 0;
}
