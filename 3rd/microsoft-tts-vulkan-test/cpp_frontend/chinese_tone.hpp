#pragma once
// 纯 C++17 中文第三声状态机（0x2256a0）、一/不变调（0x224a40）、
// 声学音素表（phones.txt）、中文源音素编码与词典分段回退（0x2132ac）
// 复刻 chinese_tone.mjs、native_han_phone_codec.mjs、native_han_lexical_fallback.mjs。

#include "fcs_rules.hpp"
#include <algorithm>
#include <cstdint>
#include <fstream>
#include <optional>
#include <sstream>
#include <stdexcept>
#include <string>
#include <string_view>
#include <unordered_map>
#include <vector>

namespace cpp_frontend {

// 加载 phones.txt（声学编码器音素名 -> 0..191 ID）
class AcousticPhoneTable {
    std::unordered_map<std::string, uint16_t> nameToId_;
    std::vector<std::string> idToName_;
public:
    AcousticPhoneTable() = default;

    static AcousticPhoneTable load(const std::string& path) {
        std::ifstream f(path);
        require(bool(f), "无法打开 phones.txt");
        AcousticPhoneTable t;
        std::string line;
        while (std::getline(f, line)) {
            if (!line.empty() && line.back() == '\r') line.pop_back();
            if (line.empty()) continue;
            if (line.size() >= 3 && uint8_t(line[0]) == 0xef) line.erase(0, 3);
            if (line.empty()) continue;
            // 原 0eff4c 使用冒号 strtok：连续冒号会跳过空段，如 "punc::88" -> ["punc", "88"]
            std::vector<std::string> tokens;
            size_t pos = 0;
            while (pos < line.size()) {
                while (pos < line.size() && line[pos] == ':') ++pos;
                if (pos >= line.size()) break;
                size_t end = line.find(':', pos);
                if (end == std::string::npos) end = line.size();
                tokens.push_back(line.substr(pos, end - pos));
                pos = end;
            }
            if (tokens.size() < 2) continue;
            std::string name = std::move(tokens[0]);
            for (char& ch : name) {
                if (ch >= 'A' && ch <= 'Z') ch = char(ch + 32);
            }
            const uint32_t id = uint32_t(std::stoul(tokens[1]));
            require(id < 192, "phones.txt ID 越界");
            if (t.nameToId_.find(name) == t.nameToId_.end()) {
                t.nameToId_[name] = uint16_t(id);
                if (t.idToName_.size() <= id) t.idToName_.resize(id + 1);
                t.idToName_[id] = name;
            }
        }
        require(!t.nameToId_.empty(), "phones.txt 为空");
        return t;
    }

    std::optional<uint16_t> find(const std::string& name) const {
        auto it = nameToId_.find(name);
        return it == nameToId_.end() ? std::nullopt : std::optional<uint16_t>(it->second);
    }

    uint16_t requireId(const std::string& name) const {
        auto it = nameToId_.find(name);
        require(it != nameToId_.end(), "声学音素表缺少音素");
        return it->second;
    }
};

// 原 0x2256a0 第三声状态机
inline std::vector<uint8_t> thirdToneSandhi(const std::vector<uint8_t>& tones,
                                            const std::vector<size_t>& wordLengths) {
    require(!tones.empty() && tones.size() <= 4096 && !wordLengths.empty(), "第三声输入无效");
    std::vector<uint8_t> result = tones;
    size_t end = result.size();
    for (int64_t word = int64_t(wordLengths.size()) - 1; word >= 0; --word) {
        const size_t len = wordLengths[size_t(word)];
        require(len >= 1 && len <= end, "第三声词长无效");
        const size_t start = end - len;
        int consecutive = -1;
        bool wasThird = true;
        for (int64_t idx = int64_t(end) - 1; idx >= int64_t(start); --idx) {
            const bool prevWasThird = wasThird;
            if (result[size_t(idx)] == 3) {
                wasThird = true;
                consecutive = prevWasThird ? (consecutive + 1) : 0;
                result[size_t(idx)] = uint8_t(3 - (consecutive % 2));
            } else {
                wasThird = false;
            }
            if (consecutive == 2) {
                if (!wasThird) { result[size_t(idx) + 1] = 2; consecutive = 0; }
                else if (size_t(idx) == start) { result[size_t(idx)] = 2; break; }
            }
        }
        if (size_t(word) + 1 != wordLengths.size() && result[end - 1] == 3 && result[end] == 3) {
            result[end - 1] = 2;
        }
        end = start;
    }
    return result;
}

struct YiBuWord {
    std::u16string text;
    uint16_t type = 0;
    uint16_t language = 0x804;
    std::u16string scope;
};

// 原 0x224a40 一/不变调
inline std::vector<uint8_t> yiBuToneSandhi(const std::vector<YiBuWord>& words,
                                           const std::vector<uint8_t>& tones,
                                           uint8_t followingTone = 0) {
    std::vector<char16_t> chars;
    std::vector<const YiBuWord*> owners;
    for (const auto& w : words) {
        for (char16_t c : w.text) { chars.push_back(c); owners.push_back(&w); }
    }
    require(chars.size() == tones.size(), "一不变调字数与声调数不匹配");
    std::vector<uint8_t> result = tones;
    static constexpr std::u16string_view kDigits = u"零一二三四五六七八九十";
    static constexpr std::u16string_view kPreFixed = u"第零一二三四五六七八九十百千万亿";
    static constexpr std::u16string_view kPostFixed = u"月日号零一二三四五六七八九十";
    static constexpr std::u16string_view kDots = u"点點";
    static constexpr std::u16string_view kGe = u"個个";
    static const std::array<std::u16string_view, 16> kAddrSuffixes = {
        u"路", u"马路", u"支路", u"段", u"街", u"村", u"巷", u"弄",
        u"区", u"环", u"线", u"道", u"条", u"坊", u"横", u"苑"
    };
    const auto matches = [&](int64_t idx, std::u16string_view set) {
        return idx >= 0 && idx < int64_t(chars.size()) && set.find(chars[size_t(idx)]) != std::u16string_view::npos;
    };
    const auto endsWithAny = [](std::u16string_view s) {
        for (auto suf : kAddrSuffixes) {
            if (s.size() >= suf.size() && s.substr(s.size() - suf.size()) == suf) return true;
        }
        return false;
    };

    for (size_t i = 0; i < chars.size(); ++i) {
        const char16_t ch = chars[i];
        const YiBuWord& w = *owners[i];
        if (ch != u'一' && ch != u'不') continue;
        if (w.type == 13 || w.type == 14) continue;
        if (ch == u'一' && w.language == 0x804) {
            if (w.scope == u"name") continue;
            if (w.scope == u"address" &&
                (endsWithAny(w.text) || (i + 1 < chars.size() && isCasedCharacter(uint16_t(chars[i + 1]))))) {
                continue;
            }
        }
        const uint8_t nextTone = (i + 1 < result.size()) ? result[i + 1] : 0;
        if (ch == u'不') { result[i] = (nextTone == 4) ? 2 : 4; continue; }
        const int64_t idx = int64_t(i);
        const bool fixed = matches(idx - 1, kPreFixed) || matches(idx + 1, kPostFixed) ||
            (matches(idx + 1, kDots) && matches(idx + 2, kDigits)) ||
            (matches(idx - 1, kDots) && matches(idx - 2, kDigits));
        if (fixed) { result[i] = 1; continue; }
        const uint8_t eff = nextTone ? nextTone : followingTone;
        if (eff == 4 || (eff == 5 && matches(idx + 1, kGe))) { result[i] = 2; continue; }
        result[i] = (eff >= 1 && eff <= 3) ? 4 : 1;
    }
    return result;
}

// 检查字符串是否全为汉字（含扩展区代理对）
inline bool isAllHan(std::u16string_view text) {
    if (text.empty()) return false;
    for (size_t i = 0; i < text.size();) {
        uint32_t cp = text[i];
        size_t step = 1;
        if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < text.size() && text[i + 1] >= 0xdc00 && text[i + 1] <= 0xdfff) {
            cp = 0x10000 + ((cp - 0xd800) << 10) + (text[i + 1] - 0xdc00);
            step = 2;
        }
        if (!isToneHan(cp)) return false;
        i += step;
    }
    return true;
}

inline size_t codePointCount(std::u16string_view text) {
    size_t n = 0;
    for (size_t i = 0; i < text.size();) {
        if (text[i] >= 0xd800 && text[i] <= 0xdbff && i + 1 < text.size() && text[i + 1] >= 0xdc00 && text[i + 1] <= 0xdfff) i += 2;
        else ++i;
        ++n;
    }
    return n;
}

// 原中文源音素 -> 声学音素编解码器（复刻 native_han_phone_codec.mjs）
struct ParsedHanPhones {
    std::vector<uint16_t> sourceIds;
    std::vector<std::array<std::string, 3>> syllables;
    std::vector<uint8_t> tones;
};

struct EncodedHanPhones {
    std::vector<uint16_t> ids;
    std::vector<uint8_t> tones;
};

class HanPhoneCodec {
    const PhoneConverter* converter_ = nullptr;
    const AcousticPhoneTable* phoneTable_ = nullptr;
    uint16_t delimiter_ = 0;

    static std::string u16Ascii(const std::u16string& s) {
        std::string out(s.size(), '\0');
        for (size_t i = 0; i < s.size(); ++i) out[i] = char(s[i] & 0xff);
        return out;
    }
    static std::string toLowerAscii(std::string s) {
        for (char& c : s) if (c >= 'A' && c <= 'Z') c = char(c + 32);
        return s;
    }
    static uint8_t toneFromPitch(char a, char b) {
        if (a == 'H' && b == 'H') return 1;
        if (a == 'L' && b == 'H') return 2;
        if (a == 'L' && b == 'L') return 3;
        if (a == 'H' && b == 'L') return 4;
        if (a == 'M' && b == 'M') return 5;
        throw std::runtime_error("未知声调音高组合");
    }
    static std::pair<char, char> pitchFromTone(uint8_t t) {
        switch (t) {
            case 1: return {'H', 'H'};
            case 2: return {'L', 'H'};
            case 3: return {'L', 'L'};
            case 4: return {'H', 'L'};
            case 5: return {'M', 'M'};
            default: throw std::runtime_error("未知声调编号");
        }
    }

public:
    HanPhoneCodec(const PhoneConverter& converter, const AcousticPhoneTable& phoneTable)
        : converter_(&converter), phoneTable_(&phoneTable), delimiter_(phoneTable.requireId("-")) {}

    ParsedHanPhones parse(std::u16string_view phones, std::optional<size_t> expectedLen = std::nullopt) const {
        require(!phones.empty() && phones.size() <= 384, "中文源音素串无效");
        ParsedHanPhones out;
        out.sourceIds.reserve(phones.size());
        std::vector<std::vector<std::string>> rawSyl(1);
        for (char16_t ch : phones) {
            const uint16_t id = uint16_t(ch);
            out.sourceIds.push_back(id);
            const auto* namePtr = converter_->nameOf(id);
            require(namePtr != nullptr, "中文源音素 ID 未映射");
            const std::string name = u16Ascii(*namePtr);
            if (name == "-") rawSyl.emplace_back();
            else rawSyl.back().push_back(name);
        }
        require(!rawSyl.empty() && (!expectedLen.has_value() || rawSyl.size() == *expectedLen), "中文音节数不匹配");
        out.syllables.reserve(rawSyl.size());
        out.tones.reserve(rawSyl.size());
        for (const auto& s : rawSyl) {
            require(s.size() == 3 && s[1].size() >= 3 && s[2].size() >= 3 &&
                    s[1][s[1].size() - 2] == '_' && s[2][s[2].size() - 2] == '_', "中文音节三元结构无效");
            out.syllables.push_back({s[0], s[1], s[2]});
            out.tones.push_back(toneFromPitch(s[1].back(), s[2].back()));
        }
        return out;
    }

    EncodedHanPhones encode(std::u16string_view text, const ParsedHanPhones& part,
                            uint8_t followingTone = 0, bool primaryNonHan = false,
                            std::u16string_view beforeChars = {}, std::u16string_view afterChars = {},
                            std::u16string_view scope = {}) const {
        const auto third = thirdToneSandhi(part.tones, {part.tones.size()});
        std::vector<uint8_t> tones = third;
        const size_t cpCnt = codePointCount(text);
        if (!primaryNonHan && cpCnt == text.size()) {
            static constexpr std::u16string_view kDigits = u"零一二三四五六七八九十";
            static constexpr std::u16string_view kDots = u"点點";
            const bool beforeDecimal = beforeChars.size() >= 2 &&
                kDigits.find(beforeChars[beforeChars.size() - 2]) != std::u16string_view::npos &&
                kDots.find(beforeChars.back()) != std::u16string_view::npos;
            const bool afterDecimal = afterChars.size() >= 2 &&
                kDots.find(afterChars[0]) != std::u16string_view::npos &&
                kDigits.find(afterChars[1]) != std::u16string_view::npos;
            if (text == u"一" && (beforeDecimal || afterDecimal)) {
                tones = {1};
            } else {
                tones = yiBuToneSandhi({{std::u16string(text), 0, 2052, std::u16string(scope)}},
                                       third, text == u"一" ? followingTone : uint8_t(0));
            }
        }
        std::vector<uint16_t> ids;
        ids.reserve(part.syllables.size() * 4);
        for (size_t s = 0; s < part.syllables.size(); ++s) {
            if (s) ids.push_back(delimiter_);
            const auto [p1, p2] = pitchFromTone(tones[s]);
            ids.push_back(phoneTable_->requireId(toLowerAscii(part.syllables[s][0])));
            std::string s1 = part.syllables[s][1]; s1.back() = p1;
            std::string s2 = part.syllables[s][2]; s2.back() = p2;
            ids.push_back(phoneTable_->requireId(toLowerAscii(s1)));
            ids.push_back(phoneTable_->requireId(toLowerAscii(s2)));
        }
        return {std::move(ids), std::move(tones)};
    }
};

// 原 2132ac 中文词典分段回退（逐最长前缀切分未登录汉字词）
inline std::optional<std::u16string> segmentHanLexicalFallback(const Lexicon& zhLexicon,
                                                               const PhoneConverter& zhConverter,
                                                               std::u16string_view text) {
    if (!isAllHan(text) || text.size() > 127) return std::nullopt;
    const auto sepOpt = zhConverter.lookup(u"-");
    require(sepOpt.has_value(), "缺少中文音节分隔符");
    const uint16_t sep = *sepOpt;
    std::u16string out;
    size_t start = 0;
    size_t covered = 0;
    while (start < text.size()) {
        size_t end = text.size();
        bool foundPart = false;
        while (end > start) {
            const std::u16string part(text.substr(start, end - start));
            const auto cands = zhLexicon.pronunciations(part);
            if (!cands.empty()) {
                foundPart = true;
                covered += (end - start);
                if (!cands[0].phones.empty()) {
                    if (!out.empty()) out.push_back(char16_t(sep));
                    out.append(cands[0].phones);
                }
                break;
            }
            --end;
        }
        if (!foundPart) return std::nullopt;
        start = std::max(start + 1, end);
    }
    if (covered != text.size() || out.empty()) return std::nullopt;
    return out;
}

} // namespace cpp_frontend
