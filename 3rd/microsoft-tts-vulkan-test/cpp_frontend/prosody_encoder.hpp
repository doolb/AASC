#pragma once
// 纯 C++17 完整晓晓文本前端：输入预处理、词类别分类、上下文发音（词典回退/FCS/RNN/CRF/英文）、
// 0dca80 全 7 阶段韵律、2052.INI 静音配置、0fb704 四阶段静音投影及 plain/SSML 多段编码器
// 复刻 native_input_prepare.mjs、native_kind_*.mjs、native_context_pronunciation.mjs、
// native_acoustic_punctuation.mjs、native_quote_*.mjs、native_punctuation_chain.mjs、
// native_sentence_end.mjs、native_break_preprocess.mjs、native_silence_*.mjs、
// native_default_prosody.mjs、native_mixed_context_encoder.mjs、
// native_plain_request_encoder.mjs、native_ssml_request_encoder.mjs。

#include "english_pronouncer.hpp"
#include "ssml_parser.hpp"
#include <algorithm>
#include <array>
#include <cstdint>
#include <fstream>
#include <optional>
#include <sstream>
#include <stdexcept>
#include <string>
#include <string_view>
#include <unordered_map>
#include <unordered_set>
#include <vector>

namespace cpp_frontend {

// 原输入前置字符映射与汉字间空白转逗号（与 native_input_prepare.mjs 一致）
inline char16_t mapInputCodeUnit(uint16_t code) {
    uint16_t value = code;
    if ((code >= 0xff10 && code <= 0xff19) || (code >= 0xff21 && code <= 0xff3a) || (code >= 0xff41 && code <= 0xff5a)) {
        value = uint16_t((code + 0x120u) & 0xffffu);
    } else if (code == 0xa0 || (code >= 0x2002 && code <= 0x202f && ((0x2000000003e3ULL >> (code - 0x2002)) & 1ULL) != 0)) {
        value = 0x20;
    }
    static constexpr std::u16string_view kSrc = u"！＠＃＄％￥＾＆＊＿－＋＝｛｝＜＞，．：；？＇’‘｀｜￤／（）─～〜‧○\u3000";
    static constexpr std::u16string_view kDst = u"!@#$%¥^&*_-+={}<>,.:;?'''`||/()—~~·〇 ";
    const size_t idx = kSrc.find(char16_t(value));
    return idx != std::u16string_view::npos ? kDst[idx] : char16_t(value);
}

inline std::u16string prepareInputText(std::u16string_view text) {
    require(text.size() <= 500, "原输入前置处理超长");
    std::u16string out(text.size(), char16_t(0));
    for (size_t i = 0; i < text.size(); ++i) out[i] = mapInputCodeUnit(uint16_t(text[i]));
    const auto isBasicHan = [](uint16_t c) { return c >= 0x4e00 && c <= 0x9fa5; };
    for (size_t i = 1; i + 1 < out.size(); ++i) {
        if (!isBasicHan(uint16_t(out[i - 1])) || !isTnSpace(uint16_t(out[i]))) continue;
        size_t next = i + 1;
        while (next < out.size() && isTnSpace(uint16_t(out[next]))) ++next;
        if (next == out.size()) break;
        if (isBasicHan(uint16_t(out[next]))) out[i] = u',';
        i = next;
    }
    return out;
}

// 2052.INI [SilenceLength] 停顿时长配置
struct SilenceConfig {
    uint32_t start = 100;
    uint32_t end = 0;
    std::array<uint32_t, 9> values{0, 0, 10000, 70, 120, 350, 250, 350, 0};

    static SilenceConfig load(const std::string& path) {
        std::ifstream f(path);
        require(bool(f), "无法打开 2052.INI");
        std::unordered_map<std::string, uint32_t> kv;
        bool inSec = false;
        std::string line;
        while (std::getline(f, line)) {
            while (!line.empty() && (line.back() == '\r' || line.back() == ' ' || line.back() == '\t')) line.pop_back();
            size_t st = 0;
            while (st < line.size() && (line[st] == ' ' || line[st] == '\t')) ++st;
            line = line.substr(st);
            if (line.empty() || line[0] == ';' || line[0] == '#') continue;
            if (line.front() == '[' && line.back() == ']') {
                std::string sec = line.substr(1, line.size() - 2);
                while (!sec.empty() && (sec.back() == ' ' || sec.back() == '\t')) sec.pop_back();
                size_t s0 = 0;
                while (s0 < sec.size() && (sec[s0] == ' ' || sec[s0] == '\t')) ++s0;
                inSec = (sec.substr(s0) == "SilenceLength");
                continue;
            }
            if (!inSec) continue;
            const size_t eq = line.find('=');
            if (eq == std::string::npos || eq == 0) continue;
            std::string k = line.substr(0, eq), v = line.substr(eq + 1);
            while (!k.empty() && (k.back() == ' ' || k.back() == '\t')) k.pop_back();
            size_t v0 = 0;
            while (v0 < v.size() && (v[v0] == ' ' || v[v0] == '\t')) ++v0;
            v = v.substr(v0);
            kv[k] = uint32_t(std::stoul(v));
        }
        SilenceConfig cfg;
        cfg.start = kv.at("SpeakSessionStart");
        cfg.end = kv.at("SpeakSessionEnd");
        cfg.values = {
            kv.at("WordBoundary"),
            kv.at("IntermPhraseBoundary"),
            10000u,
            kv.at("NonPuncIntonationPhraseBoundary"),
            kv.at("ParalStructIntonationPhraseBoundary"),
            kv.at("SentenceBoundary"),
            kv.at("IntonationPhraseBoundary"),
            kv.at("SentenceBoundary"),
            0u
        };
        return cfg;
    }
};

// punc.txt 声学标点表与连续消费（复刻 native_acoustic_punctuation.mjs）
class AcousticPunctuation {
    struct Row { std::u16string input; std::string output; int priority = 99; };
    std::vector<Row> rows_;

    static std::u16string utf8ToU16(std::string_view s) {
        std::u16string out;
        for (size_t i = 0; i < s.size();) {
            uint32_t cp = 0;
            const uint8_t b0 = uint8_t(s[i]);
            if (b0 < 0x80) { cp = b0; ++i; }
            else if ((b0 & 0xe0) == 0xc0 && i + 1 < s.size()) {
                cp = ((b0 & 0x1f) << 6) | (uint8_t(s[i + 1]) & 0x3f); i += 2;
            } else if ((b0 & 0xf0) == 0xe0 && i + 2 < s.size()) {
                cp = ((b0 & 0x0f) << 12) | ((uint8_t(s[i + 1]) & 0x3f) << 6) | (uint8_t(s[i + 2]) & 0x3f); i += 3;
            } else if ((b0 & 0xf8) == 0xf0 && i + 3 < s.size()) {
                cp = ((b0 & 0x07) << 18) | ((uint8_t(s[i + 1]) & 0x3f) << 12) | ((uint8_t(s[i + 2]) & 0x3f) << 6) | (uint8_t(s[i + 3]) & 0x3f); i += 4;
            } else { ++i; continue; }
            if (cp <= 0xffff) out.push_back(char16_t(cp));
            else {
                const uint32_t v = cp - 0x10000;
                out.push_back(char16_t(0xd800 + (v >> 10)));
                out.push_back(char16_t(0xdc00 + (v & 0x3ff)));
            }
        }
        return out;
    }

    static std::string u16ToUtf8(std::u16string_view sv) {
        std::string out;
        for (size_t i = 0; i < sv.size(); ++i) {
            uint32_t cp = sv[i];
            if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < sv.size() && sv[i + 1] >= 0xdc00 && sv[i + 1] <= 0xdfff) {
                cp = 0x10000 + ((cp - 0xd800) << 10) + (sv[++i] - 0xdc00);
            }
            if (cp < 0x80) out.push_back(char(cp));
            else if (cp < 0x800) { out.push_back(char(0xc0 | (cp >> 6))); out.push_back(char(0x80 | (cp & 0x3f))); }
            else if (cp < 0x10000) { out.push_back(char(0xe0 | (cp >> 12))); out.push_back(char(0x80 | ((cp >> 6) & 0x3f))); out.push_back(char(0x80 | (cp & 0x3f))); }
            else { out.push_back(char(0xf0 | (cp >> 18))); out.push_back(char(0x80 | ((cp >> 12) & 0x3f))); out.push_back(char(0x80 | ((cp >> 6) & 0x3f))); out.push_back(char(0x80 | (cp & 0x3f))); }
        }
        return out;
    }

    static std::u16string trimCrt(std::u16string_view s) {
        size_t a = 0, b = s.size();
        while (a < b && isSentenceCrtSpace(uint16_t(s[a]))) ++a;
        while (b > a && isSentenceCrtSpace(uint16_t(s[b - 1]))) --b;
        return std::u16string(s.substr(a, b - a));
    }

public:
    AcousticPunctuation() = default;

    static AcousticPunctuation load(const std::string& path) {
        std::ifstream f(path, std::ios::binary);
        require(bool(f), "无法打开 punc.txt");
        std::string content((std::istreambuf_iterator<char>(f)), std::istreambuf_iterator<char>());
        AcousticPunctuation ap;
        size_t start = 0;
        for (size_t end = 0; end <= content.size(); ++end) {
            if (end < content.size() && content[end] != '\n') continue;
            std::string_view line(content.data() + start, end - start);
            start = end + 1;
            if (!line.empty() && line.back() == '\r') line.remove_suffix(1);
            if (!line.empty() && uint8_t(line[0]) == 0xef && line.size() >= 3) line.remove_prefix(3);
            std::vector<std::string> toks;
            size_t i = 0;
            while (i < line.size()) {
                while (i < line.size() && line[i] == ' ') ++i;
                size_t j = i;
                while (j < line.size() && line[j] != ' ') ++j;
                if (j > i) toks.emplace_back(line.substr(i, j - i));
                i = j;
            }
            if (toks.empty()) continue;
            std::u16string inp = trimCrt(utf8ToU16(toks[0]));
            std::string outName = "punc" + u16ToUtf8(trimCrt(utf8ToU16(toks.size() >= 2 ? toks[1] : toks[0])));
            int prio = 99;
            if (toks.size() >= 3) {
                char* ep = nullptr;
                long v = std::strtol(toks[2].c_str(), &ep, 10);
                prio = (ep != toks[2].c_str()) ? int(v) : 0;
            }
            ap.rows_.push_back({std::move(inp), std::move(outName), prio});
        }
        return ap;
    }

    std::pair<std::string, int> mapOne(const std::u16string& text) const {
        for (const auto& r : rows_) if (r.input == text) return {r.output, r.priority};
        return {rows_.empty() ? ("punc" + u16ToUtf8(text)) : std::string{}, 99};
    }

    template <typename WordT>
    std::pair<std::string, size_t> consume(const std::vector<WordT>& words, size_t start) const {
        const auto [firstOut, firstPrio] = mapOne(words[start].text);
        std::string output = firstOut;
        size_t end = start;
        while (end + 1 < words.size() && words[end + 1].kind == 1) {
            ++end;
            const auto [nextOut, nextPrio] = mapOne(words[end].text);
            output = (nextPrio <= firstPrio) ? nextOut : firstOut;
        }
        return {output, end};
    }
};

// 成对引号模式表（MSTTSLocZhCN.dat）
struct QuotePattern { uint16_t left = 0, right = 0; uint32_t flag = 0; };

inline std::vector<QuotePattern> loadQuotePatterns(const LanguageResources& zhContainer) {
    const auto bytes = zhContainer.find("e39044b50b05664f9c0176bf4e35a648", "a41dc8e4dfe9d64ab13b0eb491a81b45", 65536);
    require(bool(bytes) && bytes.size >= 8 && bytes.u32(0) == 0x804u, "缺少引号模式资源");
    const uint32_t count = bytes.u32(4);
    std::vector<QuotePattern> out;
    out.reserve(count);
    for (uint32_t i = 0; i < count; ++i) {
        const size_t off = 8 + size_t(i) * 8;
        out.push_back({bytes.u16(off), bytes.u16(off + 2), bytes.u32(off + 4)});
    }
    return out;
}

// 最终段输出结构（直接对接 aasc_tts_engine.hpp）
struct SilenceInsertion {
    size_t phoneIndex = 1;
    uint32_t durationMs = 0;
};

struct EncodedSegment {
    std::vector<int32_t> phoneIds;
    std::vector<float> speedRatios;
    std::vector<SilenceInsertion> silences;
    double rateRatio = 1.0;
    std::u16string text;
};

struct EncodedRequest {
    std::vector<EncodedSegment> segments;
    bool unitSpeed = true;
};

// ============================================================================
// 完整纯 C++17 晓晓文本前端引擎（整合阶段 1-4 全部模块，共享单一只读 mmap）
// ============================================================================
class XiaoxiaoFrontend {
    std::string modelDir_;
    LanguageResources zhContainer_;
    LanguageResources enContainer_;
    SentenceLanguage sentLang_;
    WordBreaker wordBreaker_;
    FstWhitelist whitelist_;
    TnNetwork zhTn_;
    PostPipeline postPipeline_;
    Lexicon zhLex_;
    Lexicon enLex_;
    PosDefinitions zhPosDefs_;
    PosDefinitions enPosDefs_;
    PosRules zhPosRules_;
    CrossPosMapping crossPos_;
    FcsTable kindTable_;
    PhoneConverter zhPhoneConv_;
    PhoneConverter enPhoneConv_;
    PhoneComparator zhPhoneComp_;
    PolyphonyRnn zhPolyRnn_;
    CrfModelSet zhCrfs_;
    PronunciationRuleEngine fcsEngine_;
    AcousticPhoneTable phoneTable_;
    HanPhoneCodec hanCodec_;
    EnglishWordEncoder enEncoder_;
    AcousticPunctuation acousticPunc_;
    std::vector<QuotePattern> quotePatterns_;
    SilenceConfig silenceConfig_;
    std::unordered_map<uint16_t, std::u16string> zhPosNames_;
    uint16_t bosId_, br0Id_, br4Id_, stopId_, dashId_;

    static std::u16string asciiToU16(const std::string& s) {
        std::u16string out(s.size(), char16_t(0));
        for (size_t i = 0; i < s.size(); ++i) out[i] = char16_t(uint8_t(s[i]));
        return out;
    }

    static bool isPuncOrSymbolOnly(std::u16string_view s) {
        if (s.empty()) return false;
        for (size_t i = 0; i < s.size();) {
            uint32_t cp = s[i];
            size_t step = 1;
            if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < s.size() && s[i + 1] >= 0xdc00 && s[i + 1] <= 0xdfff) {
                cp = 0x10000 + ((cp - 0xd800) << 10) + (s[i + 1] - 0xdc00);
                step = 2;
            }
            if (cp <= 0xffff) {
                const uint16_t u = uint16_t(cp);
                if (isToneHan(cp) || isLatinChar(u) || isGreekChar(u) || (u >= '0' && u <= '9') ||
                    isTnSpace(u) || isSentenceCrtDigit(u)) return false;
            }
            i += step;
        }
        return true;
    }

    static bool isPrimaryNonHanAllowed(std::u16string_view s, bool primaryLatin) {
        if (s.empty()) return false;
        if (primaryLatin) {
            bool allAscii = true;
            for (char16_t c : s) if (!((c >= u'A' && c <= u'Z') || (c >= u'a' && c <= u'z'))) { allAscii = false; break; }
            if (allAscii) return true;
        }
        // [\p{N}\p{P}\p{S}]+
        for (size_t i = 0; i < s.size();) {
            uint32_t cp = s[i];
            size_t step = 1;
            if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < s.size() && s[i + 1] >= 0xdc00 && s[i + 1] <= 0xdfff) {
                cp = 0x10000 + ((cp - 0xd800) << 10) + (s[i + 1] - 0xdc00);
                step = 2;
            }
            if (cp <= 0xffff) {
                const uint16_t u = uint16_t(cp);
                if (isToneHan(cp) || isLatinChar(u) || isGreekChar(u) || isTnSpace(u)) return false;
            }
            i += step;
        }
        return true;
    }

    static bool containsHan(std::u16string_view s) {
        for (size_t i = 0; i < s.size();) {
            uint32_t cp = s[i];
            size_t step = 1;
            if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < s.size() && s[i + 1] >= 0xdc00 && s[i + 1] <= 0xdfff) {
                cp = 0x10000 + ((cp - 0xd800) << 10) + (s[i + 1] - 0xdc00);
                step = 2;
            }
            if (isToneHan(cp)) return true;
            i += step;
        }
        return false;
    }

    static bool isSinglePuncOrSymbol(std::u16string_view s) {
        return codePointCount(s) == 1 && isPuncOrSymbolOnly(s);
    }

    static bool hasTrimmedContent(std::u16string_view s) {
        for (char16_t c : s) if (!isTnSpace(uint16_t(c)) && !isSentenceSpace(uint16_t(c))) return true;
        return false;
    }

    static size_t workerSsmlTextOffset() {
        // `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="zh-CN"><voice name="Microsoft Xiaoxiao (Natural) - Chinese (Simplified, China)"><prosody rate="+0.00%">`.length
        return 181;
    }

    // 词类别分类器（复刻 native_kind_sentence.mjs）
    struct KindWord {
        std::u16string text;
        uint8_t kind = 0;
        uint32_t subtype = 8;
        uint16_t tag = 65535;
        uint32_t start = 0;
        uint32_t length = 0;
        std::optional<std::u16string> attribute;
        bool normalizedOrigin = false;
        bool normalizedContinues = false;
        uint32_t inlineBreakMs = 0;
        bool english = false;
        bool primaryLatin = false;
        bool fcsSilent = false;
    };

    void classifyKindSentence(std::vector<KindWord>& words) const {
        const auto posName = [&](uint16_t tag) -> const std::u16string& {
            auto it = zhPosNames_.find(tag);
            require(it != zhPosNames_.end(), "词类别未知词性");
            return it->second;
        };
        const auto boundaryBetween = [&](int64_t aIdx, int64_t bIdx) -> uint32_t {
            if (aIdx < 0 || bIdx < 0 || aIdx >= int64_t(words.size()) || bIdx >= int64_t(words.size())) return 0;
            const auto& a = words[size_t(aIdx)];
            const auto& b = words[size_t(bIdx)];
            if (a.attribute.has_value() && b.attribute.has_value() && a.start == b.start && *a.attribute != u"sp:default") return 1;
            return (a.start + a.length) < b.start ? 1u : 0u;
        };

        for (size_t cur = 0; cur < words.size(); ++cur) {
            const int32_t key = kindTable_.lookup(words[cur].text);
            if (key < 0) continue;

            // 句段起点（native_kind_segment.mjs）
            int64_t segStart = (words[cur].kind == 0) ? int64_t(cur) : -1;
            for (int64_t p = int64_t(cur) - 1; p >= 0; --p) {
                if (words[size_t(p)].kind == 1 && words[size_t(p)].subtype >= 1 && words[size_t(p)].subtype <= 3) break;
                if (words[size_t(p)].kind == 0) segStart = p;
            }
            // 注：入口 sourceSpanNodes=0 & pronNonempty=0 => secondarySkip 恒为 1，故 prior first/second 仅取决于直接前词且 following 为 null
            int64_t priorFirst = -1;
            if (cur > 0 && words[cur - 1].kind == 0) priorFirst = int64_t(cur) - 1;

            const auto provider = [&](uint32_t attr) -> FcsValue {
                if (attr == kindTable_.attributeCount() - 1) return std::u16string(u"W");
                switch (attr) {
                    case 0: return words[cur].text;
                    case 1: return posName(words[cur].tag);
                    case 2: return priorFirst >= 0 ? words[size_t(priorFirst)].text : std::u16string{};
                    case 3: return posName(priorFirst >= 0 ? words[size_t(priorFirst)].tag : zhPosDefs_.defaultTag());
                    case 4: return std::u16string{};
                    case 5: return posName(zhPosDefs_.defaultTag());
                    case 6: return segStart >= 0 ? words[size_t(segStart)].text : std::u16string{};
                    case 7: return posName(segStart >= 0 ? words[size_t(segStart)].tag : zhPosDefs_.defaultTag());
                    case 8: return std::u16string{};
                    case 9: return posName(zhPosDefs_.defaultTag());
                    case 10: {
                        uint32_t cnt = 0;
                        if (segStart >= 0) for (size_t p = size_t(segStart); p < words.size(); ++p) if (words[p].kind == 0) ++cnt;
                        return cnt;
                    }
                    case 11: {
                        std::u16string t = u" ";
                        if (segStart >= 0) {
                            for (size_t p = size_t(segStart); p < words.size(); ++p) {
                                if (words[p].kind == 0) { t.append(words[p].text); t.push_back(u' '); }
                            }
                        }
                        return t;
                    }
                    case 12: return cur > 0 ? words[cur - 1].text : std::u16string{};
                    case 13: return cur + 1 < words.size() ? words[cur + 1].text : std::u16string{};
                    case 14: return boundaryBetween(int64_t(cur) - 1, int64_t(cur));
                    case 15: return boundaryBetween(int64_t(cur), int64_t(cur) + 1);
                    case 16: return posName(cur > 0 ? words[cur - 1].tag : zhPosDefs_.defaultTag());
                    case 17: return posName(cur + 1 < words.size() ? words[cur + 1].tag : zhPosDefs_.defaultTag());
                    case 18: {
                        std::u16string t;
                        if (segStart >= 0) {
                            for (size_t p = size_t(segStart); p < words.size(); ++p) {
                                if (words[p].kind == 0) {
                                    t.append(words[p].text); t.push_back(u'/');
                                    t.append(posName(words[p].tag)); t.push_back(u' ');
                                }
                            }
                        }
                        return t;
                    }
                    case 19: return cur >= 2 ? words[cur - 2].text : std::u16string{};
                    case 20: return cur + 2 < words.size() ? words[cur + 2].text : std::u16string{};
                    default: throw std::runtime_error("未知词类别属性");
                }
            };

            const auto rule = kindTable_.findRule(uint32_t(key), provider);
            const uint32_t subtype = rule.has_value() ? std::get<uint32_t>(rule->value) : 8u;
            if (rule.has_value() && subtype != 8u) words[cur].kind = 1;
            words[cur].subtype = subtype;
            if (subtype != 8u && cur > 0 && words[cur - 1].kind == 0) words[cur - 1].subtype = subtype;
        }
    }

    // 单段混语编码核心（复刻 native_mixed_context_encoder.mjs + native_default_prosody.mjs）
    struct SsmlSegmentContext {
        std::vector<SsmlNode> nodes;
        bool followingBoundary = false;
    };

    EncodedSegment encodeSegment(std::u16string_view rawText, uint32_t sourceBase,
                                 const SsmlSegmentContext* ssmlCtx = nullptr) const {
        const std::u16string source = prepareInputText(rawText);

        // 1. 后分词与规范化（SSML 保留 break / spell-out 独立切分点）
        PostPipelineResult postRes;
        if (!ssmlCtx) {
            postRes = postPipeline_.prepareProsody(source, 0);
        } else {
            std::vector<size_t> cuts = {0, source.size()};
            for (const auto& n : ssmlCtx->nodes) {
                if (n.kind == 1) cuts.push_back(n.start);
                if (n.kind == 4) {
                    for (size_t at = n.start; at <= n.start + n.length; ++at) cuts.push_back(at);
                }
            }
            std::sort(cuts.begin(), cuts.end());
            cuts.erase(std::unique(cuts.begin(), cuts.end()), cuts.end());
            for (size_t i = 0; i + 1 < cuts.size(); ++i) {
                const size_t st = cuts[i];
                const std::u16string_view piece = std::u16string_view(source).substr(st, cuts[i + 1] - st);
                if (!hasTrimmedContent(piece)) continue;
                auto sub = postPipeline_.prepareProsody(piece, uint32_t(st));
                for (auto& c : sub.chain) { c.start += st; postRes.chain.push_back(std::move(c)); }
                for (auto& b : sub.before) postRes.before.push_back(std::move(b));
                for (auto& a : sub.after) postRes.after.push_back(std::move(a));
                for (auto& p : sub.prosodyWords) postRes.prosodyWords.push_back(std::move(p));
                for (auto& n : sub.normalizations) postRes.normalizations.push_back(std::move(n));
                for (auto& o : sub.origins) postRes.origins.push_back(std::move(o));
            }
        }

        // 2. 两遍 POS（原始词一遍 + 每个规范化展开组一遍）
        const auto runPosPass = [&](const std::vector<std::tuple<std::u16string, uint16_t, bool>>& items) {
            std::vector<PosToken> toks;
            toks.reserve(items.size());
            for (const auto& [txt, tag, normOrig] : items) {
                const bool foreign = !normOrig && isEnglishPosWord(txt);
                PosCandidates cands = foreign
                    ? prepareCrossPosCandidates(enLex_, txt, enPosDefs_, zhPosDefs_, crossPos_)
                    : preparePosCandidates(zhLex_, txt, zhPosDefs_);
                if (!normOrig && !foreign && cands.candidates.empty() && !containsHan(txt)) {
                    cands = prepareCrossPosCandidates(enLex_, txt, enPosDefs_, zhPosDefs_, crossPos_);
                }
                const uint16_t effTag = (tag == 65535) ? zhPosDefs_.defaultTag() : tag;
                const uint8_t kind = (tag == 65535 || tag == zhPosDefs_.defaultTag()) ? 0 : 3;
                toks.push_back({txt, effTag, kind, std::move(cands.variants), std::move(cands.candidates)});
            }
            return tagPosTokens(std::move(toks), zhPosDefs_, zhPosRules_, true, false, nullptr);
        };

        std::vector<std::tuple<std::u16string, uint16_t, bool>> rawItems;
        rawItems.reserve(postRes.after.size());
        for (const auto& w : postRes.after) rawItems.emplace_back(w.text, w.tag, false);
        const auto rawTagged = runPosPass(rawItems);

        // 更新 origins 的初始 tag（对应 projectNativeNormalizedOrigins(result, {sourceTags})）
        std::vector<PosToken> selected;
        selected.reserve(postRes.origins.size());
        for (size_t i = 0; i < postRes.origins.size();) {
            const auto& orig = postRes.origins[i];
            if (!orig.normalizedOrigin) {
                size_t srcIdx = size_t(-1);
                for (size_t k = 0; k < postRes.after.size(); ++k) {
                    if (postRes.after[k].start == orig.start && postRes.after[k].sourceLength == orig.length &&
                        postRes.after[k].text == orig.text) { srcIdx = k; break; }
                }
                require(srcIdx != size_t(-1), "规范化来源对齐失败");
                selected.push_back(rawTagged[srcIdx]);
                ++i;
                continue;
            }
            size_t end = i;
            while (end < postRes.origins.size() && postRes.origins[end].normalizedContinues) ++end;
            std::vector<std::tuple<std::u16string, uint16_t, bool>> groupItems;
            for (size_t k = i; k <= end; ++k) {
                uint16_t t = postRes.origins[k].tag;
                if (i == end) {
                    for (size_t s = 0; s < postRes.after.size(); ++s) {
                        if (postRes.after[s].start == orig.start && postRes.after[s].sourceLength == orig.length) {
                            t = rawTagged[s].tag; break;
                        }
                    }
                }
                groupItems.emplace_back(postRes.origins[k].text, t, true);
            }
            auto grpTagged = runPosPass(groupItems);
            for (auto& gt : grpTagged) selected.push_back(std::move(gt));
            i = end + 1;
        }

        const size_t W = postRes.origins.size();
        // 3. 主词典读音 & 英文外语标记
        std::vector<std::optional<std::u16string>> primaryPhones(W);
        std::vector<bool> external(W, false);
        std::vector<std::vector<uint16_t>> enEncoded(W);
        std::vector<std::optional<std::u16string>> initialPhones(W);

        for (size_t i = 0; i < W; ++i) {
            const auto& txt = selected[i].word;
            const auto prons = zhLex_.pronunciations(txt);
            primaryPhones[i] = selectNativePronunciation(prons, selected[i].tag);
            const bool isEnWord = isEnglishPronunciationWord(txt);
            // 精确复刻 native_kind_request.mjs line 200
            if (isEnWord) {
                external[i] = !primaryPhones[i].has_value() || enEncoder_.hasMixlingual(txt);
            } else if (!primaryPhones[i].has_value() && isSinglePuncOrSymbol(txt)) {
                external[i] = enEncoder_.hasMixlingual(txt);
            }
            if (external[i]) {
                enEncoded[i] = enEncoder_.encodeWordPhones(txt, selected[i].tag);
                if (primaryPhones[i].has_value()) {
                    initialPhones[i] = primaryPhones[i];
                } else {
                    const auto ec = enLex_.pronunciations(txt);
                    if (!ec.empty()) {
                        const auto sel = selectNativePronunciation(ec, selected[i].tag);
                        initialPhones[i] = sel.has_value() ? sel : std::optional<std::u16string>(ec[0].phones);
                    }
                }
            } else {
                initialPhones[i] = primaryPhones[i];
            }
        }

        // 4. 构造词类别输入并执行词类别分类
        std::vector<KindWord> words(W);
        for (size_t i = 0; i < W; ++i) {
            words[i].text = postRes.origins[i].text;
            words[i].kind = 0;
            words[i].subtype = 8;
            words[i].tag = selected[i].tag;
            words[i].start = sourceBase + postRes.origins[i].start;
            words[i].length = postRes.origins[i].length;
            words[i].attribute = postRes.origins[i].attribute;
            words[i].normalizedOrigin = postRes.origins[i].normalizedOrigin;
            words[i].normalizedContinues = postRes.origins[i].normalizedContinues;
            words[i].inlineBreakMs = postRes.origins[i].inlineBreakMs;
            words[i].english = external[i];
            words[i].primaryLatin = !external[i] && isEnglishPronunciationWord(words[i].text);
        }
        classifyKindSentence(words);

        // 5. 中文词典分段回退 -> FCS 发音规则 -> 多音字 RNN / CRF 上下文覆盖
        std::vector<FcsWordInput> fcsIn(W);
        for (size_t i = 0; i < W; ++i) {
            std::optional<std::u16string> ph = initialPhones[i];
            std::optional<uint32_t> src;
            if ((!ph.has_value() || ph->empty()) && words[i].kind == 0 && !words[i].english && isAllHan(words[i].text)) {
                auto fb = segmentHanLexicalFallback(zhLex_, zhPhoneConv_, words[i].text);
                if (fb.has_value()) { ph = std::move(fb); src = 16u; }
            }
            fcsIn[i] = {words[i].text, words[i].tag, words[i].kind, words[i].start, words[i].length,
                        words[i].attribute, ph, src, 0u, words[i].english, true};
        }
        auto fcsOut = fcsEngine_.prepare(fcsIn);

        // 多音字 RNN + CRF 上下文覆盖（与 native_context_pronunciation.mjs 一致）
        std::vector<std::u16string> wordTexts(W);
        for (size_t i = 0; i < W; ++i) wordTexts[i] = words[i].text;
        bool rnnComputed = false;
        std::vector<std::optional<std::pair<RnnPrediction, std::optional<std::u16string>>>> rnnCands(W);

        for (size_t i = 0; i < W; ++i) {
            if (words[i].kind != 0) continue;
            if (fcsOut[i].source.has_value() && *fcsOut[i].source == 13u) continue;
            const auto& thMap = zhPolyRnn_.thresholds();
            if (thMap.count(words[i].text)) {
                if (!rnnComputed) {
                    rnnComputed = true;
                    std::vector<PolyphonyTokenDesc> pdescs(W);
                    for (size_t k = 0; k < W; ++k) pdescs[k] = {words[k].text, 0x804, words[k].kind};
                    const auto flat = flattenPolyphonyTokens(pdescs);
                    const auto preds = zhPolyRnn_.predictDetails(flat.symbols);
                    for (size_t k = 0; k < W; ++k) {
                        if (!thMap.count(words[k].text)) continue;
                        if (flat.spans[k].second == 1) {
                            const auto& pr = preds[flat.spans[k].first];
                            rnnCands[k] = {pr, zhPolyRnn_.selectCandidate(words[k].text, pr)};
                        }
                    }
                }
                if (rnnCands[i].has_value() && rnnCands[i]->second.has_value()) {
                    const auto conv = zhPhoneConv_.convert(*rnnCands[i]->second, 384);
                    if (conv.status == 0 && !conv.truncated && !conv.ids.empty()) {
                        std::vector<uint16_t> curIds;
                        if (fcsOut[i].phones.has_value()) {
                            for (char16_t ch : *fcsOut[i].phones) curIds.push_back(uint16_t(ch));
                        }
                        const auto wb = writeRnnPronunciation(conv.ids, fcsOut[i].source.value_or(1u), curIds,
                                                              zhLex_, words[i].text, zhPhoneComp_);
                        if (wb.written) {
                            std::u16string ph(wb.ids.size(), char16_t(0));
                            for (size_t k = 0; k < wb.ids.size(); ++k) ph[k] = char16_t(wb.ids[k]);
                            fcsOut[i].phones = std::move(ph);
                            fcsOut[i].source = 21u;
                        }
                    }
                }
                continue;
            }
            if (const auto* cm = zhCrfs_.find(words[i].text)) {
                if (!fcsOut[i].source.has_value() || *fcsOut[i].source == 16u) {
                    const auto pred = predictCrfWord(*cm, wordTexts, i);
                    const auto sel = selectCrfPronunciation(pred);
                    if (sel.has_value()) {
                        const auto conv = zhPhoneConv_.convert(*sel, 385);
                        if (conv.status == 0 && !conv.truncated && !conv.ids.empty()) {
                            std::u16string ph(conv.ids.size(), char16_t(0));
                            for (size_t k = 0; k < conv.ids.size(); ++k) ph[k] = char16_t(conv.ids[k]);
                            fcsOut[i].phones = std::move(ph);
                            fcsOut[i].source = 22u;
                        }
                    }
                }
            }
        }

        // 6. 解析每个词的声学音素准备信息
        struct WordPart {
            bool present = false;
            bool english = false;
            bool primaryLatin = false;
            std::vector<uint16_t> ids; // 仅英文或 SSML 拼读直接填好
            ParsedHanPhones han;
            size_t syllableCount = 0;
        };
        std::vector<WordPart> parts(W);
        for (size_t i = 0; i < W; ++i) {
            // SSML <say-as interpret-as="characters"> 拼读节点
            bool isSpellOut = false;
            if (ssmlCtx) {
                for (const auto& n : ssmlCtx->nodes) {
                    if (n.kind == 4 && postRes.origins[i].start >= n.start &&
                        postRes.origins[i].start < n.start + n.length) {
                        isSpellOut = true; break;
                    }
                }
            }
            if (isSpellOut) {
                parts[i].present = true;
                parts[i].english = true;
                parts[i].ids = enEncoder_.encodeSpelloutWord(words[i].text);
                size_t syl = 1;
                for (uint16_t id : parts[i].ids) if (id == dashId_) ++syl;
                parts[i].syllableCount = syl;
                continue;
            }
            const bool fcsSilent = !fcsOut[i].phones.has_value() && fcsOut[i].source.has_value() &&
                                   (*fcsOut[i].source == 13u || *fcsOut[i].source == 14u);
            if (words[i].kind == 1 || (!fcsOut[i].phones.has_value() && (isPuncOrSymbolOnly(words[i].text) || fcsSilent))) {
                if (words[i].kind == 0 && fcsSilent) words[i].fcsSilent = true;
                continue;
            }
            if (words[i].english) {
                parts[i].present = true;
                parts[i].english = true;
                parts[i].ids = enEncoded[i];
                size_t syl = 1;
                for (uint16_t id : parts[i].ids) if (id == dashId_) ++syl;
                parts[i].syllableCount = syl;
                continue;
            }
            const bool isHan = isAllHan(words[i].text);
            const bool primNonHan = !isHan && fcsOut[i].phones.has_value() && isPrimaryNonHanAllowed(words[i].text, words[i].primaryLatin);
            require((isHan || primNonHan) && fcsOut[i].phones.has_value(), "未覆盖词发音");
            parts[i].present = true;
            parts[i].english = false;
            parts[i].primaryLatin = primNonHan;
            parts[i].han = hanCodec_.parse(*fcsOut[i].phones, isHan ? std::optional<size_t>(codePointCount(words[i].text)) : std::nullopt);
            parts[i].syllableCount = parts[i].han.syllables.size();
        }

        // 7. 0dca80 韵律与停顿链（复刻 native_default_prosody.mjs）
        struct ProsWord {
            uint8_t kind = 0;
            int subtype = -1;
            int skip = 0;
            int guardA = 0;
            int guardB = 0;
            int hasPron = 0;
            int state = 2;
            int level = 0;
            int marker = 0;
            int stateLocked = 0;
            int hasBreakFlag = 0;
            size_t syllables = 0;
            std::u16string text;
            int lexicalIndex = -1;
            uint32_t explicitDuration = 0;
            uint32_t duration = 0;
            int breakStrength = -7;
            int ssmlNodeIndex = -1;
        };

        std::vector<ProsWord> lexical(W);
        for (size_t i = 0; i < W; ++i) {
            const bool hasInline = words[i].inlineBreakMs > 0;
            lexical[i] = {
                words[i].kind, words[i].kind == 1 ? int(words[i].subtype) : -1, 0,
                (words[i].normalizedContinues && !hasInline) ? 1 : 0, 0,
                parts[i].syllableCount > 0 ? 1 : 0, 2, 0, 0, 0, hasInline ? 1 : 0,
                parts[i].syllableCount, words[i].text, int(i), 0, 0, -7, -1
            };
        }

        // SSML 显式 <break> 投影（0dcd40）
        std::unordered_map<size_t, int> ssmlAcousticBreaks;
        std::unordered_map<int, std::vector<ProsWord>> ssmlMarkers;
        std::unordered_map<int, uint32_t> ssmlTimedDurations;
        if (ssmlCtx) {
            // 按顺序把 SSML break 节点与词链合并
            std::vector<ProsWord> merged;
            size_t nextW = 0, textEnd = 0;
            for (size_t ni = 0; ni < ssmlCtx->nodes.size(); ++ni) {
                const auto& n = ssmlCtx->nodes[ni];
                if (n.kind == 1) {
                    ProsWord bw{};
                    bw.kind = 3; bw.text = u" "; bw.skip = 1; bw.hasPron = 0; bw.state = 2; bw.level = 0;
                    bw.breakStrength = n.explicitBreak.timeMs.has_value() ? -1 : n.explicitBreak.strength;
                    bw.explicitDuration = n.explicitBreak.timeMs.value_or(0);
                    bw.ssmlNodeIndex = int(ni);
                    merged.push_back(bw);
                } else if (n.kind == 0 || n.kind == 4 || n.kind == 9) {
                    textEnd += n.length;
                    while (nextW < W && postRes.origins[nextW].start < textEnd) {
                        merged.push_back(lexical[nextW++]);
                    }
                }
            }
            while (nextW < W) merged.push_back(lexical[nextW++]);
            // applyNativeExplicitBreak (0dcd40)
            for (size_t k = 0; k < merged.size(); ++k) {
                if (merged[k].kind != 3 || merged[k].ssmlNodeIndex < 0) continue;
                const int st = merged[k].breakStrength;
                int prevIdx = -1;
                for (int64_t p = int64_t(k) - 1; p >= 0; --p) {
                    if ((merged[size_t(p)].kind == 0 || merged[size_t(p)].kind == 4) && merged[size_t(p)].hasPron) {
                        prevIdx = int(p); break;
                    }
                }
                if (prevIdx >= 0 && st >= -6 && st <= -1) {
                    auto& pv = merged[size_t(prevIdx)];
                    if (st == -1) pv.state = 1;
                    else if (st == -2) pv.state = 2;
                    else if (st == -3) { pv.state = 3; pv.level = 1; }
                    else if (st == -4) { pv.state = 4; pv.level = 3; }
                    else if (st == -5) { pv.state = 5; pv.level = 7; }
                    else if (st == -6) pv.state = 5;
                    pv.stateLocked = 1;
                    pv.guardB = 1;
                }
                if (merged[k].explicitDuration > 0) {
                    merged[k].duration = merged[k].explicitDuration;
                    ssmlTimedDurations[merged[k].ssmlNodeIndex] = merged[k].duration;
                }
            }
            // 回写到 lexical 并收集 ssmlMarkers / ssmlAcousticBreaks
            int prevLex = -1;
            for (const auto& mw : merged) {
                if (mw.lexicalIndex >= 0) {
                    lexical[size_t(mw.lexicalIndex)] = mw;
                    if (mw.hasPron) prevLex = mw.lexicalIndex;
                    continue;
                }
                const bool isNone = (mw.breakStrength == -1 && !ssmlTimedDurations.count(mw.ssmlNodeIndex));
                if (!isNone) ssmlMarkers[prevLex].push_back(mw);
                if (prevLex >= 0) {
                    ssmlAcousticBreaks[size_t(prevLex)] = isNone ? 1 : 3;
                    if (!isNone) lexical[size_t(prevLex)].hasBreakFlag = 1;
                }
            }
        }

        int initialSilIdx = -1;
        for (size_t i = 0; i < W; ++i) if (parts[i].syllableCount > 0) { initialSilIdx = int(i); break; }
        require(initialSilIdx >= 0, "段落无可读音节");

        // 第 1 阶段 0fb704 静音插入
        std::vector<ProsWord> chain;
        chain.reserve(W + 8);
        const auto pushSil = [&](const ProsWord& sw) { chain.push_back(sw); };
        ProsWord prefixSil{3, -1, 1, 0, 0, 1, 5, 7, 0, 0, 0, 1, u" ", -1, 0, 0, -7, -1};
        ProsWord inlineSil{3, -1, 1, 0, 0, 1, 2, 0, 0, 0, 0, 1, u" ", -1, 0, 0, -7, -1};
        if (auto it = ssmlMarkers.find(-1); it != ssmlMarkers.end()) {
            for (const auto& m : it->second) {
                ProsWord s = inlineSil; s.explicitDuration = m.explicitDuration; s.duration = m.duration; pushSil(s);
            }
        }
        for (size_t i = 0; i < W; ++i) {
            if (int(i) == initialSilIdx) pushSil(prefixSil);
            chain.push_back(lexical[i]);
            if (lexical[i].hasBreakFlag == 1 && !ssmlMarkers.count(int(i))) pushSil(inlineSil);
            if (auto it = ssmlMarkers.find(int(i)); it != ssmlMarkers.end()) {
                for (const auto& m : it->second) {
                    ProsWord s = inlineSil; s.explicitDuration = m.explicitDuration; s.duration = m.duration; pushSil(s);
                }
            }
        }

        // 0dd1ec 标点链
        const int sentenceType = (words.back().kind == 1 && words.back().subtype == 6) ? 1 : 0;
        const auto prevPron = [&](size_t pos) -> int {
            for (int64_t p = int64_t(pos) - 1; p >= 0; --p) {
                if ((chain[size_t(p)].kind == 0 || chain[size_t(p)].kind == 4) && chain[size_t(p)].hasPron) return int(p);
            }
            return -1;
        };
        for (size_t i = 0; i < chain.size(); ++i) {
            if (chain[i].kind != 1) continue;
            const int prevIdx = prevPron(i);
            bool terminal = true;
            for (size_t k = i + 1; k < chain.size(); ++k) if (chain[k].skip == 0) { terminal = false; break; }
            const auto doMiddle = [&]() {
                chain[i].marker = 1;
                if (prevIdx >= 0) {
                    auto& pv = chain[size_t(prevIdx)];
                    if (pv.state < 4 && pv.guardA == 0 && pv.guardB == 0) { pv.state = 4; pv.level = 6; }
                }
            };
            const auto doEnding = [&](int mk) {
                chain[i].marker = mk;
                if (prevIdx >= 0 && chain[size_t(prevIdx)].guardB == 0) {
                    chain[size_t(prevIdx)].state = 5;
                    chain[size_t(prevIdx)].level = 7;
                }
            };
            const int sub = chain[i].subtype;
            if (sub == 1 || sub == 2 || sub == 3 || sub == 7) {
                if (terminal) doEnding(7); else doMiddle();
            } else if (sub == 4) {
                if (terminal) doEnding(7);
            } else if (sub == 5 || sub == 6) {
                if (terminal) doEnding(sub == 5 ? 2 : (sentenceType == 1 ? 3 : 4));
                else if (prevIdx >= 0) doMiddle();
            }
        }

        // 0dd92c 引号范围与引号链
        std::vector<std::pair<size_t, size_t>> qStack, qGroups;
        const auto firstPat = [&](uint16_t code) -> int {
            for (size_t p = 0; p < quotePatterns_.size(); ++p) {
                if (quotePatterns_[p].left == code || quotePatterns_[p].right == code) return int(p);
            }
            return -1;
        };
        for (size_t i = 0; i < chain.size(); ++i) {
            if ((chain[i].kind != 0 && chain[i].kind != 1) || chain[i].text.size() != 1) continue;
            const int pi = firstPat(uint16_t(chain[i].text[0]));
            if (pi < 0) continue;
            const int expected = quotePatterns_[size_t(pi)].flag ? firstPat(quotePatterns_[size_t(pi)].right) : pi;
            int match = int(qStack.size()) - 1;
            while (match >= 0 && int(qStack[size_t(match)].first) != expected) --match;
            if (match < 0) qStack.emplace_back(size_t(pi), i);
            else { const size_t st = qStack[size_t(match)].second; qStack.resize(size_t(match)); qGroups.emplace_back(st, i); }
        }
        int lastPron = -1;
        for (int64_t i = int64_t(chain.size()) - 1; i >= 0; --i) {
            if ((chain[size_t(i)].kind == 0 || chain[size_t(i)].kind == 4) && chain[size_t(i)].hasPron) { lastPron = int(i); break; }
        }
        const auto markQuotePrev = [&](size_t pos, bool isEnd) {
            const int idx = prevPron(pos);
            if (idx < 0 || (isEnd && idx == lastPron)) return;
            auto& w = chain[size_t(idx)];
            if (w.state >= 3 || w.guardB != 0) return;
            if (w.stateLocked == 0) w.state = 3;
            w.level = 1; w.stateLocked = 1; w.guardB = 1;
        };
        for (const auto& [st, en] : qGroups) {
            size_t cnt = 0, sylSum = 0;
            for (size_t k = st; k < en; ++k) {
                if ((chain[k].kind == 0 || chain[k].kind == 4) && chain[k].hasPron) { ++cnt; sylSum += chain[k].syllables; }
            }
            if (cnt <= 1 || sylSum <= 3) continue;
            chain[st].marker = 10; markQuotePrev(st, false);
            chain[en].marker = 11; markQuotePrev(en, true);
        }

        // 0dd7b0 句尾定级 + 0dd694 标志停顿
        size_t endIdx = chain.size() - 1;
        while (endIdx > 0 && (chain[endIdx].skip != 0 || chain[endIdx].hasPron == 0)) --endIdx;
        if (chain[endIdx].stateLocked == 0) chain[endIdx].state = 5;
        chain[endIdx].level = 7;
        for (auto& w : chain) {
            if (w.hasBreakFlag == 1 && w.stateLocked == 0) { w.state = 4; w.level = 4; }
        }

        // 提取每个原始词的最终 state
        std::vector<int> finalState(W, 2);
        for (const auto& w : chain) {
            if (w.lexicalIndex >= 0) finalState[size_t(w.lexicalIndex)] = w.state;
        }

        // 8. 拼接声学编码器音素 ID 与静音事件
        EncodedSegment seg;
        seg.text = std::u16string(rawText);
        seg.phoneIds.push_back(bosId_);
        seg.phoneIds.push_back(br0Id_);
        size_t emittedWords = 0;
        std::vector<std::pair<size_t, size_t>> wordBoundaries;

        for (size_t i = 0; i < W; ++i) {
            if (!parts[i].present) {
                const auto [outPunc, endPos] = acousticPunc_.consume(words, i);
                i = endPos;
                if (emittedWords > 0 && !outPunc.empty()) {
                    if (auto pid = phoneTable_.find(outPunc); pid.has_value()) seg.phoneIds.push_back(*pid);
                    if (i + 1 < W || (ssmlCtx && ssmlCtx->followingBoundary)) seg.phoneIds.push_back(br0Id_);
                }
                continue;
            }
            std::vector<uint16_t> wordIds;
            if (parts[i].english) {
                wordIds = parts[i].ids;
            } else {
                std::u16string beforeChars, afterChars;
                if (!parts[i].primaryLatin) {
                    for (int64_t p = int64_t(i) - 1; p >= 0 && beforeChars.size() < 2; --p) {
                        if (!parts[size_t(p)].present || parts[size_t(p)].english || parts[size_t(p)].primaryLatin) break;
                        beforeChars = words[size_t(p)].text + beforeChars;
                    }
                    for (size_t n = i + 1; n < W && afterChars.size() < 2; ++n) {
                        if (!parts[n].present || parts[n].english || parts[n].primaryLatin) break;
                        afterChars += words[n].text;
                    }
                }
                const uint8_t nextTone = (i + 1 < W && parts[i + 1].present && !parts[i + 1].english && !parts[i + 1].han.tones.empty())
                    ? parts[i + 1].han.tones[0] : uint8_t(0);
                const auto enc = hanCodec_.encode(words[i].text, parts[i].han, nextTone, parts[i].primaryLatin,
                                                  beforeChars, afterChars, words[i].attribute.value_or(std::u16string{}));
                wordIds = std::move(enc.ids);
            }
            for (uint16_t id : wordIds) seg.phoneIds.push_back(id);
            int brNum = std::max(1, std::min(4, finalState[i] - 1));
            if (auto it = ssmlAcousticBreaks.find(i); it != ssmlAcousticBreaks.end()) brNum = it->second;
            seg.phoneIds.push_back(phoneTable_.requireId("br" + std::to_string(brNum)));
            wordBoundaries.emplace_back(i, seg.phoneIds.size() - 1);
            ++emittedWords;
        }
        seg.phoneIds.push_back(stopId_);
        seg.speedRatios.assign(seg.phoneIds.size(), 1.0f);

        if (ssmlCtx) {
            for (size_t ni = 0; ni < ssmlCtx->nodes.size(); ++ni) {
                const auto& n = ssmlCtx->nodes[ni];
                if (n.kind != 1) continue;
                uint32_t dur = 0;
                if (auto it = ssmlTimedDurations.find(int(ni)); it != ssmlTimedDurations.end()) {
                    dur = it->second;
                } else {
                    const int st = n.explicitBreak.strength;
                    dur = (st == -7) ? silenceConfig_.values[0] : uint32_t((-st - 1) * 250);
                }
                size_t phoneIdx = 1;
                for (const auto& [wi, bnd] : wordBoundaries) {
                    if (postRes.origins[wi].start < n.start) phoneIdx = bnd;
                }
                seg.silences.push_back({phoneIdx, dur});
            }
        }
        return seg;
    }

public:
    explicit XiaoxiaoFrontend(const std::string& modelDir)
        : modelDir_(modelDir),
          zhContainer_(modelDir + "/MSTTSLocZhCN.dat"),
          enContainer_(modelDir + "/MSTTSLocEnUS.dat"),
          sentLang_(SentenceLanguage::load(zhContainer_)),
          wordBreaker_(*loadNativeWordBreaker(modelDir)),
          whitelist_(loadNativeFstWhitelist(modelDir, true)),
          zhTn_(TnNetwork::load(zhContainer_, false)),
          postPipeline_(zhContainer_, wordBreaker_, whitelist_, zhTn_),
          zhLex_(*loadNativeLexicon(modelDir, "ZhCN")),
          enLex_(*loadNativeLexicon(modelDir, "EnUS")),
          zhPosDefs_(PosDefinitions::load(zhContainer_)),
          enPosDefs_(PosDefinitions::load(enContainer_)),
          zhPosRules_(PosRules::load(zhContainer_)),
          crossPos_(CrossPosMapping::load(zhContainer_)),
          kindTable_(FcsTable::loadKindTable(zhContainer_)),
          zhPhoneConv_(PhoneConverter::load(zhContainer_)),
          enPhoneConv_(PhoneConverter::load(enContainer_)),
          zhPhoneComp_(PhoneComparator::load(zhContainer_)),
          zhPolyRnn_(PolyphonyRnn::load(zhContainer_)),
          zhCrfs_(CrfModelSet::load(zhContainer_)),
          fcsEngine_(modelDir, zhContainer_, zhPosDefs_, zhPhoneConv_, zhLex_),
          phoneTable_(AcousticPhoneTable::load(modelDir + "/phones.txt")),
          hanCodec_(zhPhoneConv_, phoneTable_),
          enEncoder_(modelDir, zhContainer_, enContainer_, enLex_, enPosDefs_, zhPosDefs_, zhPosRules_, crossPos_, zhPhoneConv_, enPhoneConv_, phoneTable_),
          acousticPunc_(AcousticPunctuation::load(modelDir + "/punc.txt")),
          quotePatterns_(loadQuotePatterns(zhContainer_)),
          silenceConfig_(SilenceConfig::load(modelDir + "/2052.INI")) {
        for (const auto& a : zhPosDefs_.attributes()) zhPosNames_[a.id] = asciiToU16(a.name);
        bosId_ = phoneTable_.requireId("-bos-");
        br0Id_ = phoneTable_.requireId("br0");
        br4Id_ = phoneTable_.requireId("br4");
        stopId_ = phoneTable_.requireId("~");
        dashId_ = phoneTable_.requireId("-");
    }

    // 纯文本请求编码（复刻 native_plain_request_encoder.mjs）
    EncodedRequest preparePlain(std::u16string_view text) const {
        require(!text.empty() && text.size() <= 8192, "plain 请求长度无效");
        auto prod = SentenceProducer::createPlain(std::u16string(text), sentLang_);
        const auto produced = prod.produceAll();
        EncodedRequest req;
        size_t totalPhones = 0;
        const size_t baseOff = workerSsmlTextOffset();
        for (const auto& seg : produced) {
            if (seg.text.empty()) continue;
            auto enc = encodeSegment(seg.text, uint32_t(baseOff + seg.start), nullptr);
            totalPhones += enc.phoneIds.size();
            require(req.segments.size() < 256 && totalPhones <= 16384, "plain 请求段数或音素超限");
            req.segments.push_back(std::move(enc));
        }
        require(!req.segments.empty(), "plain 请求无可朗读内容");
        return req;
    }

    // SSML 请求编码（复刻 native_ssml_request_encoder.mjs）
    EncodedRequest prepareSsml(std::u16string_view ssml) const {
        const auto parsed = parseSsml(ssml);
        std::vector<std::vector<SsmlNode>> groups;
        std::vector<SsmlNode> current;
        const auto flush = [&]() { if (!current.empty()) { groups.push_back(std::move(current)); current.clear(); } };
        for (const auto& n : parsed) {
            if (n.voice.has_value()) {
                require(*n.voice == u"Microsoft Xiaoxiao (Natural) - Chinese (Simplified, China)", "SSML 音色不受支持");
            }
            if (n.lang.has_value()) {
                std::u16string lo = *n.lang;
                for (char16_t& c : lo) if (c >= u'A' && c <= u'Z') c = char16_t(c + 32);
                require(lo == u"zh-cn", "SSML 语言不受支持");
            }
            require(n.kind != 9, "SSML phoneme 尚未覆盖");
            (void)parseSsmlRate(n.rate);
            if (n.kind == 6 || n.kind == 7) { flush(); continue; }
            current.push_back(n);
        }
        flush();

        std::vector<std::vector<SsmlNode>> nonemptyGroups;
        for (auto& g : groups) {
            bool any = false;
            for (const auto& n : g) if (hasTrimmedContent(n.text)) { any = true; break; }
            if (any) nonemptyGroups.push_back(std::move(g));
        }

        EncodedRequest req;
        size_t totalPhones = 0;
        for (size_t gi = 0; gi < nonemptyGroups.size(); ++gi) {
            const auto& grp = nonemptyGroups[gi];
            const size_t base = grp[0].start;
            std::u16string text;
            for (const auto& n : grp) text.append(n.text);
            if (!hasTrimmedContent(text)) continue;

            auto prod = SentenceProducer::createPlain(text, sentLang_);
            for (const auto& range : prod.produceAll()) {
                if (!hasTrimmedContent(range.text)) continue;
                SsmlSegmentContext sctx{};
                sctx.followingBoundary = (gi + 1 < nonemptyGroups.size() && range.end == text.size());
                double rateRatio = 1.0;
                bool rateFound = false;
                for (const auto& n : grp) {
                    const size_t st = n.start - base;
                    if (n.kind == 1) {
                        if ((st > range.start || (range.start == 0 && st == 0)) && st <= range.end) {
                            SsmlNode cn = n;
                            cn.start = st - range.start;
                            sctx.nodes.push_back(std::move(cn));
                        }
                        continue;
                    }
                    const size_t left = std::max(st, range.start);
                    const size_t right = std::min(st + n.length, range.end);
                    if (left < right) {
                        SsmlNode cn = n;
                        cn.text = n.text.substr(left - st, right - left);
                        cn.start = left - range.start;
                        cn.length = right - left;
                        if (!rateFound && hasTrimmedContent(cn.text)) {
                            rateRatio = parseSsmlRate(cn.rate);
                            rateFound = true;
                        }
                        sctx.nodes.push_back(std::move(cn));
                    }
                }
                auto enc = encodeSegment(range.text, uint32_t(workerSsmlTextOffset()), &sctx);
                enc.rateRatio = rateRatio;
                totalPhones += enc.phoneIds.size();
                require(req.segments.size() < 256 && totalPhones <= 16384, "SSML 段数或音素超限");
                req.segments.push_back(std::move(enc));
            }
        }
        require(!req.segments.empty(), "SSML 无可朗读内容");
        return req;
    }
};

} // namespace cpp_frontend
