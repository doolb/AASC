#pragma once
// 纯 C++17 原 FCS 规则表（词类别表 resultType=0 与发音规则表 resultType=1）、
// 全部 27 项上下文发音属性（0..26）、域专属表（address/name/message）与 214f70 发音筛选器
// 复刻 native_kind_predicate.mjs、native_kind_table.mjs、
// native_pronunciation_rules.mjs、native_pronunciation_selector.mjs。

#include "polyphony.hpp"
#include <algorithm>
#include <cstdint>
#include <functional>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>
#include <unordered_map>
#include <variant>
#include <vector>

namespace cpp_frontend {

namespace detail {

struct StepRun { uint16_t start, end; uint8_t step; };

inline bool inStepRuns(const StepRun* runs, size_t count, uint16_t code) {
    size_t lo = 0, hi = count;
    while (lo < hi) {
        const size_t mid = lo + (hi - lo) / 2;
        if (code < runs[mid].start) hi = mid;
        else if (code > runs[mid].end) lo = mid + 1;
        else return runs[mid].step == 1 || ((code - runs[mid].start) % runs[mid].step) == 0;
    }
    return false;
}

inline constexpr StepRun kUnicodeLu[] = {
    {65,90,1},{192,214,1},{216,222,1},{256,310,2},{313,327,2},{330,376,2},{377,381,2},{385,386,1},
    {388,390,2},{391,393,2},{394,395,1},{398,401,1},{403,404,1},{406,408,1},{412,413,1},{415,416,1},
    {418,422,2},{423,425,2},{428,430,2},{431,433,2},{434,435,1},{437,439,2},{440,440,1},{444,444,1},
    {452,452,1},{455,455,1},{458,458,1},{461,475,2},{478,494,2},{497,497,1},{500,502,2},{503,504,1},
    {506,562,2},{570,571,1},{573,574,1},{577,579,2},{580,582,1},{584,590,2},{880,882,2},{886,886,1},
    {895,895,1},{902,904,2},{905,906,1},{908,910,2},{911,913,2},{914,929,1},{931,939,1},{975,975,1},
    {978,980,1},{984,1006,2},{1012,1012,1},{1015,1017,2},{1018,1018,1},{1021,1071,1},{1120,1152,2},{1162,1216,2},
    {1217,1229,2},{1232,1326,2},{1329,1366,1},{4256,4293,1},{4295,4295,1},{4301,4301,1},{5024,5109,1},{7305,7305,1},
    {7312,7354,1},{7357,7359,1},{7680,7828,2},{7838,7934,2},{7944,7951,1},{7960,7965,1},{7976,7983,1},{7992,7999,1},
    {8008,8013,1},{8025,8031,2},{8040,8047,1},{8120,8123,1},{8136,8139,1},{8152,8155,1},{8168,8172,1},{8184,8187,1},
    {8450,8450,1},{8455,8455,1},{8459,8461,1},{8464,8466,1},{8469,8469,1},{8473,8477,1},{8484,8490,2},{8491,8493,1},
    {8496,8499,1},{8510,8511,1},{8517,8517,1},{8579,8579,1},{11264,11311,1},{11360,11362,2},{11363,11364,1},{11367,11373,2},
    {11374,11376,1},{11378,11378,1},{11381,11381,1},{11390,11392,1},{11394,11490,2},{11499,11501,2},{11506,11506,1},{42560,42604,2},
    {42624,42650,2},{42786,42798,2},{42802,42862,2},{42873,42877,2},{42878,42886,2},{42891,42893,2},{42896,42898,2},{42902,42922,2},
    {42923,42926,1},{42928,42932,1},{42934,42948,2},{42949,42951,1},{42953,42955,2},{42956,42972,2},{42997,42997,1},{65313,65338,1}
};

inline constexpr StepRun kUnicodeLl[] = {
    {97,122,1},{181,181,1},{223,246,1},{248,255,1},{257,311,2},{312,328,2},{329,375,2},{378,382,2},
    {383,384,1},{387,389,2},{392,392,1},{396,397,1},{402,402,1},{405,405,1},{409,411,1},{414,414,1},
    {417,421,2},{424,426,2},{427,429,2},{432,432,1},{436,438,2},{441,442,1},{445,447,1},{454,454,1},
    {457,457,1},{460,476,2},{477,495,2},{496,496,1},{499,501,2},{505,563,2},{564,569,1},{572,572,1},
    {575,576,1},{578,578,1},{583,591,2},{592,659,1},{662,687,1},{881,883,2},{887,887,1},{891,893,1},
    {912,912,1},{940,974,1},{976,977,1},{981,983,1},{985,1007,2},{1008,1011,1},{1013,1013,1},{1016,1016,1},
    {1019,1020,1},{1072,1119,1},{1121,1153,2},{1163,1215,2},{1218,1230,2},{1231,1327,2},{1376,1416,1},{4304,4346,1},
    {4349,4351,1},{5112,5117,1},{7296,7304,1},{7306,7306,1},{7424,7467,1},{7531,7543,1},{7545,7578,1},{7681,7829,2},
    {7830,7837,1},{7839,7935,2},{7936,7943,1},{7952,7957,1},{7968,7975,1},{7984,7991,1},{8000,8005,1},{8016,8023,1},
    {8032,8039,1},{8048,8061,1},{8064,8071,1},{8080,8087,1},{8096,8103,1},{8112,8116,1},{8118,8119,1},{8126,8126,1},
    {8130,8132,1},{8134,8135,1},{8144,8147,1},{8150,8151,1},{8160,8167,1},{8178,8180,1},{8182,8183,1},{8458,8458,1},
    {8462,8463,1},{8467,8467,1},{8495,8495,1},{8500,8500,1},{8505,8505,1},{8508,8509,1},{8518,8521,1},{8526,8526,1},
    {8580,8580,1},{11312,11359,1},{11361,11361,1},{11365,11366,1},{11368,11372,2},{11377,11379,2},{11380,11382,2},{11383,11387,1},
    {11393,11491,2},{11492,11492,1},{11500,11502,2},{11507,11507,1},{11520,11557,1},{11559,11559,1},{11565,11565,1},{42561,42605,2},
    {42625,42651,2},{42787,42799,2},{42800,42801,1},{42803,42865,2},{42866,42872,1},{42874,42876,2},{42879,42887,2},{42892,42894,2},
    {42897,42899,2},{42900,42901,1},{42903,42921,2},{42927,42927,1},{42933,42947,2},{42952,42954,2},{42957,42971,2},{42998,42998,1},
    {43002,43002,1},{43824,43866,1},{43872,43880,1},{43888,43967,1},{64256,64262,1},{64275,64279,1},{65345,65370,1}
};

} // namespace detail

inline bool isUnicodeLu(uint16_t code) {
    return detail::inStepRuns(detail::kUnicodeLu, sizeof(detail::kUnicodeLu) / sizeof(detail::StepRun), code);
}

inline bool isUnicodeLl(uint16_t code) {
    return detail::inStepRuns(detail::kUnicodeLl, sizeof(detail::kUnicodeLl) / sizeof(detail::StepRun), code);
}

// 原 18019c2c8 词大小写类别：0xffffffff 空、120 全大写、110 大写+末小写、90 首大写混合、70 首大写其余小写、50 全小写、30 首小写混合、5 其他
inline uint32_t fcsCaseClass(std::u16string_view word) {
    if (word.empty()) return 0xffffffffu;
    size_t i = 0;
    if (isUnicodeLu(uint16_t(word[0]))) {
        while (i < word.size() && isUnicodeLu(uint16_t(word[i]))) ++i;
        if (i == word.size()) return 120u;
        if (i == word.size() - 1 && isUnicodeLl(uint16_t(word[i]))) return 110u;
        if (i > 1) return 90u;
        while (i < word.size() && isUnicodeLl(uint16_t(word[i]))) ++i;
        return i == word.size() ? 70u : 90u;
    }
    if (isUnicodeLl(uint16_t(word[0]))) {
        while (i < word.size() && isUnicodeLl(uint16_t(word[i]))) ++i;
        return i == word.size() ? 50u : 30u;
    }
    return 5u;
}

using FcsValue = std::variant<uint32_t, std::u16string>;

// 原 1a82e0 词模式匹配与 FCS 谓词求值
inline bool applyFcsPredicate(uint32_t op, const FcsValue& val, const FcsValue& constant) {
    if (op >= 1 && op <= 5) {
        const int32_t left = int32_t(std::get<uint32_t>(val));
        const int32_t right = int32_t(std::get<uint32_t>(constant));
        switch (op) {
            case 1: return left == right;
            case 2: return left < right;
            case 3: return left <= right;
            case 4: return left > right;
            case 5: return left >= right;
            default: return false;
        }
    }
    const auto& v = std::get<std::u16string>(val);
    const auto& c = std::get<std::u16string>(constant);
    const auto foldAscii = [](std::u16string_view s) {
        std::u16string out(s);
        for (char16_t& ch : out) if (ch >= u'A' && ch <= u'Z') ch = char16_t(ch + 32);
        return out;
    };
    const auto startsWith = [](std::u16string_view a, std::u16string_view b) {
        return a.size() >= b.size() && a.substr(0, b.size()) == b;
    };
    const auto endsWith = [](std::u16string_view a, std::u16string_view b) {
        return a.size() >= b.size() && a.substr(a.size() - b.size()) == b;
    };
    switch (op) {
        case 6: return v == c;
        case 7: return startsWith(v, c);
        case 8: return endsWith(v, c);
        case 9: return !c.empty() && v.find(c) != std::u16string::npos;
        case 10: return !v.empty() && c.find(v) != std::u16string::npos;
        case 11: return v.size() == c.size() && (v == c || foldAscii(v) == foldAscii(c));
        case 12: return c.size() <= v.size() && (startsWith(v, c) || startsWith(foldAscii(v), foldAscii(c)));
        case 13: return !c.empty() && c.size() <= v.size() && (v.find(c) != std::u16string::npos || foldAscii(v).find(foldAscii(c)) != std::u16string::npos);
        case 14: return !v.empty() && v.size() <= c.size() && (c.find(v) != std::u16string::npos || foldAscii(c).find(foldAscii(v)) != std::u16string::npos);
        case 15: return v != c;
        case 20: {
            if (v.empty()) return false;
            size_t inputIdx = 0, matched = 0, wordStart = 0, patIdx = 0, scan = 0;
            bool matchedLast = false;
            do {
                if (patIdx >= c.size()) break;
                const char16_t expected = c[patIdx];
                if (v[inputIdx] == expected) {
                    ++inputIdx;
                } else if (expected == u'*') {
                    while (inputIdx < v.size() && v[inputIdx] != u' ' && v[inputIdx] != u'/') ++inputIdx;
                } else {
                    matchedLast = false;
                    while (scan < v.size() && v[scan] != u' ') { ++wordStart; ++scan; }
                    inputIdx = wordStart + 1;
                    ++scan;
                    matched = 0;
                    patIdx = 0;
                    wordStart = inputIdx;
                    continue;
                }
                matchedLast = true;
                ++matched;
                ++patIdx;
            } while (inputIdx < v.size());
            return matchedLast && c.size() <= matched;
        }
        case 21: return c.size() <= v.size() && (endsWith(v, c) || endsWith(foldAscii(v), foldAscii(c)));
        default: throw std::runtime_error("不支持的 FCS 谓词操作符");
    }
}

// 原只读 mmap FCS 规则表（resultType=0 词类别表 / resultType=1 发音规则表）
class FcsTable {
    ResourceSlice bytes_;
    uint32_t expectedType_ = 0;
    uint32_t attributeCount_ = 0;
    uint32_t count_ = 0;
    uint32_t attributeOffset_ = 0;
    uint32_t indexOffset_ = 0;

    std::u16string decodeStr(uint32_t offset) const {
        const uint16_t len = bytes_.u16(offset);
        return bytes_.utf16(size_t(offset) + 2, size_t(len) * 2);
    }

    int compareKey(std::u16string_view text, uint32_t idx) const {
        const uint32_t off = bytes_.u32(indexOffset_ + size_t(idx) * 16 + 4);
        const uint16_t len = bytes_.u16(off);
        const size_t limit = std::min<size_t>(text.size(), len);
        for (size_t i = 0; i < limit; ++i) {
            const uint16_t b = bytes_.u16(size_t(off) + 2 + i * 2);
            if (uint16_t(text[i]) != b) return int(uint16_t(text[i])) - int(b);
        }
        return text.size() < len ? -1 : (text.size() > len ? 1 : 0);
    }

public:
    FcsTable() = default;

    static FcsTable parse(const ResourceSlice& bytes, uint32_t expectedType) {
        require(bytes && bytes.size >= 20 && bytes.size <= 4 * 1024 * 1024 && (expectedType == 0 || expectedType == 1),
                "FCS 表资源无效");
        FcsTable t;
        t.bytes_ = bytes;
        t.expectedType_ = expectedType;
        const uint32_t sz = bytes.u32(0);
        t.attributeCount_ = bytes.u32(4);
        t.count_ = bytes.u32(8);
        t.attributeOffset_ = bytes.u32(12);
        t.indexOffset_ = bytes.u32(16);
        require(sz == bytes.size && t.attributeCount_ > 0 && t.attributeCount_ <= 256 &&
                t.count_ > 0 && t.count_ <= 65535 &&
                t.attributeOffset_ >= 20 && t.attributeOffset_ + t.attributeCount_ * 4 <= sz &&
                t.indexOffset_ >= 20 && t.indexOffset_ + t.count_ * 16 <= sz, "FCS 表头无效");
        return t;
    }

    static FcsTable loadKindTable(const LanguageResources& container) {
        const auto slice = container.find("9e35a2005fc08241aacc31bef50d04ef", "73504d4d80af404b941702da510d2bdc", 4 * 1024 * 1024);
        require(bool(slice), "缺少词类别 FCS 表");
        return parse(slice, 0);
    }

    static std::optional<FcsTable> loadPronunciationTable(const LanguageResources& container) {
        const auto slice = container.find("1be649e8760dee41bb54e3250cfd21c3", "9e693c4a5842584f81d2b7361b927eff", 4 * 1024 * 1024);
        if (!slice) return std::nullopt;
        auto t = parse(slice, 1);
        require(t.attributeCount() == 27, "发音 FCS 表属性数无效");
        return t;
    }

    uint32_t count() const { return count_; }
    uint32_t attributeCount() const { return attributeCount_; }
    bool valid() const { return bool(bytes_); }

    int32_t lookup(std::u16string_view text) const {
        if (!bytes_) return -1;
        int64_t lo = 0, hi = int64_t(count_) - 1;
        while (lo <= hi) {
            const int64_t mid = (lo + hi) / 2;
            const int cmp = compareKey(text, uint32_t(mid));
            if (cmp == 0) return int32_t(mid);
            if (cmp < 0) hi = mid - 1;
            else lo = mid + 1;
        }
        return -1;
    }

    struct RuleMatch {
        uint32_t index = 0;
        FcsValue value;
    };

    template <typename Provider>
    std::optional<RuleMatch> findRule(uint32_t keyIndex, Provider&& provider) const {
        require(keyIndex < count_, "FCS 键索引越界");
        const size_t rec = indexOffset_ + size_t(keyIndex) * 16;
        const uint32_t ruleCount = bytes_.u32(rec + 8);
        const uint32_t ruleOffset = bytes_.u32(rec + 12);
        std::unordered_map<uint32_t, FcsValue> cache;
        const auto getAttr = [&](uint32_t attr) -> const FcsValue& {
            auto it = cache.find(attr);
            if (it != cache.end()) return it->second;
            return cache.emplace(attr, provider(attr)).first->second;
        };
        for (uint32_t j = 0; j < ruleCount; ++j) {
            const size_t at = ruleOffset + size_t(j) * 16;
            const uint32_t rType = bytes_.u32(at);
            const uint32_t rRaw = bytes_.u32(at + 4);
            const uint32_t predCount = bytes_.u32(at + 8);
            const uint32_t predOffset = bytes_.u32(at + 12);
            bool matches = true;
            for (uint32_t k = 0; k < predCount; ++k) {
                const size_t row = predOffset + size_t(k) * 16;
                const uint32_t attr = bytes_.u32(row);
                const uint32_t op = bytes_.u32(row + 4);
                const uint32_t tp = bytes_.u32(row + 8);
                const uint32_t raw = bytes_.u32(row + 12);
                const FcsValue constant = (tp == 0) ? FcsValue(raw) : FcsValue(decodeStr(raw));
                if (!applyFcsPredicate(op, getAttr(attr), constant)) {
                    matches = false;
                    break;
                }
            }
            if (matches) {
                FcsValue res = (rType == 0) ? FcsValue(rRaw) : FcsValue(decodeStr(rRaw));
                return RuleMatch{j, std::move(res)};
            }
        }
        return std::nullopt;
    }
};

// FCS 发音规则输入词与输出结果
struct FcsWordInput {
    std::u16string text;
    uint16_t tag = 65535;
    uint8_t kind = 0; // 0=普通词, 1=特殊词
    uint32_t start = 0;
    uint32_t length = 0;
    std::optional<std::u16string> attribute; // e.g. sp:address
    std::optional<std::u16string> phones;    // UTF-16 音素 ID 串
    std::optional<uint32_t> source;
    uint32_t fcsFlag = 0;
    bool english = false;
    bool englishSourceReady = true;
};

struct FcsWordOutput {
    std::u16string word;
    uint16_t tag = 65535;
    std::optional<std::u16string> initialPhones;
    std::optional<std::u16string> phones;
    std::optional<uint32_t> source;
    std::optional<uint32_t> ruleIndex;
};

// 原 19b558 上下文发音规则引擎（默认 ZhCN + 域专属 address/name/message）
class PronunciationRuleEngine {
    FcsTable defaultTable_;
    std::unordered_map<std::u16string, FcsTable> scopedTables_;
    const PosDefinitions* definitions_ = nullptr;
    const PhoneConverter* converter_ = nullptr;
    const Lexicon* zhLexicon_ = nullptr;
    std::unordered_map<uint16_t, std::u16string> posNames_;
    std::unordered_map<uint16_t, std::u16string> attrNames_;

    static std::u16string asciiToU16(const std::string& s) {
        std::u16string out(s.size(), char16_t(0));
        for (size_t i = 0; i < s.size(); ++i) out[i] = char16_t(uint8_t(s[i]));
        return out;
    }

public:
    PronunciationRuleEngine(const std::string& modelDir,
                            const LanguageResources& zhContainer,
                            const PosDefinitions& definitions,
                            const PhoneConverter& converter,
                            const Lexicon& zhLexicon)
        : definitions_(&definitions), converter_(&converter), zhLexicon_(&zhLexicon) {
        auto def = FcsTable::loadPronunciationTable(zhContainer);
        require(def.has_value(), "缺少默认 ZhCN FCS 发音表");
        defaultTable_ = std::move(*def);

        static const std::array<std::pair<std::u16string, std::string>, 3> kDomains = {{
            {u"address", "ZhCN.address.dat"},
            {u"name", "ZhCN.name.dat"},
            {u"message", "ZhCN.message.dat"}
        }};
        for (const auto& [dom, file] : kDomains) {
            LanguageResources domContainer(modelDir + "/" + file);
            auto domTab = FcsTable::loadPronunciationTable(domContainer);
            if (domTab.has_value()) scopedTables_.emplace(dom, std::move(*domTab));
        }
        for (const auto& e : definitions.entries()) posNames_[e.id] = asciiToU16(e.name);
        for (const auto& a : definitions.attributes()) attrNames_[a.id] = asciiToU16(a.name);
    }

    size_t scopedCount() const { return scopedTables_.size(); }

    std::vector<FcsWordOutput> prepare(const std::vector<FcsWordInput>& words) const {
        require(!words.empty() && words.size() <= 1024, "FCS 发音规则输入无效");
        std::vector<std::optional<std::u16string>> curPhones(words.size());
        for (size_t i = 0; i < words.size(); ++i) curPhones[i] = words[i].phones;

        std::vector<FcsWordOutput> results;
        results.reserve(words.size());

        const auto textAt = [&](int64_t at) -> std::u16string {
            return (at >= 0 && at < int64_t(words.size())) ? words[size_t(at)].text : std::u16string{};
        };
        const auto posAt = [&](int64_t at) -> std::u16string {
            const uint16_t tag = (at >= 0 && at < int64_t(words.size())) ? words[size_t(at)].tag : definitions_->defaultTag();
            auto it = posNames_.find(tag);
            require(it != posNames_.end(), "FCS 未知词性编号");
            return it->second;
        };
        const auto spanStr = [&](size_t st, size_t en) -> std::u16string {
            std::u16string out;
            for (size_t k = st; k < en; ++k) { out.push_back(u' '); out.append(words[k].text); }
            out.push_back(u' ');
            return out;
        };
        const auto gapAt = [&](int64_t left, int64_t right) -> uint32_t {
            if (left < 0 || right >= int64_t(words.size())) return 0;
            const auto& a = words[size_t(left)];
            const auto& b = words[size_t(right)];
            return uint32_t((a.start + a.length) < b.start ? 1 : 0);
        };
        const auto phoneName = [&](uint16_t id) -> std::u16string {
            const auto* p = converter_->nameOf(id);
            require(p != nullptr, "FCS 未知音素编号");
            return *p;
        };
        const auto prevPhonesVec = [&](size_t cur) -> std::vector<std::u16string> {
            if (cur == 0) return {};
            const auto& ph = curPhones[cur - 1];
            if (!ph.has_value() || ph->empty()) return {};
            std::vector<std::u16string> out;
            out.reserve(ph->size());
            for (char16_t c : *ph) out.push_back(phoneName(uint16_t(c)));
            return out;
        };
        const auto pronAttrsAt = [&](int64_t at) -> std::u16string {
            require(at >= 0 && at < int64_t(words.size()), "FCS 属性 14-16 越界");
            const auto& ph = curPhones[size_t(at)];
            if (!ph.has_value()) return {};
            const auto cands = zhLexicon_->pronunciations(words[size_t(at)].text);
            for (const auto& entry : cands) {
                if (entry.phones == *ph) {
                    std::u16string out;
                    for (const auto& grp : entry.groups) {
                        for (uint32_t id : grp) {
                            auto it = attrNames_.find(uint16_t(id));
                            require(it != attrNames_.end(), "FCS 未知属性编号");
                            out.append(it->second);
                            out.push_back(u' ');
                        }
                    }
                    return out;
                }
            }
            return {};
        };

        for (size_t i = 0; i < words.size(); ++i) {
            const auto& w = words[i];
            FcsWordOutput out{w.text, w.tag, w.phones, w.phones, w.source, std::nullopt};
            if (w.kind != 0) { results.push_back(std::move(out)); continue; }

            const FcsTable* activeTable = &defaultTable_;
            int32_t activeKey = -1;
            uint32_t activeSource = 13;
            if (w.attribute.has_value() && w.attribute->size() > 3 &&
                std::u16string_view(*w.attribute).substr(0, 3) == u"sp:") {
                const std::u16string dom = w.attribute->substr(3);
                auto sit = scopedTables_.find(dom);
                if (sit != scopedTables_.end()) {
                    const int32_t sk = sit->second.lookup(w.text);
                    if (sk >= 0) {
                        activeTable = &sit->second;
                        activeKey = sk;
                        activeSource = 14;
                    }
                }
            }
            if (activeKey < 0) activeKey = defaultTable_.lookup(w.text);
            if (activeKey < 0) { results.push_back(std::move(out)); continue; }

            const int64_t cur = int64_t(i);
            const auto provider = [&](uint32_t attr) -> FcsValue {
                switch (attr) {
                    case 0: return textAt(cur);
                    case 1: return fcsCaseClass(textAt(cur));
                    case 2: return posAt(cur);
                    case 3: return textAt(cur - 1);
                    case 4: return fcsCaseClass(textAt(cur - 1));
                    case 5: return posAt(cur - 1);
                    case 6: return textAt(cur + 1);
                    case 7: return fcsCaseClass(textAt(cur + 1));
                    case 8: return posAt(cur + 1);
                    case 9: {
                        const bool hasNext = i + 1 < words.size();
                        const auto& ph = hasNext ? curPhones[i + 1] : std::optional<std::u16string>{};
                        const uint16_t id = !ph.has_value() ? uint16_t(0x20) : (ph->empty() ? uint16_t(0) : uint16_t((*ph)[0]));
                        const auto nm = phoneName(id);
                        return nm.empty() ? std::u16string{} : nm.substr(0, 1);
                    }
                    case 10: return spanStr(0, words.size());
                    case 11: return uint32_t(1);
                    case 12: return spanStr(0, i);
                    case 13: return spanStr(i + 1, words.size());
                    case 14: return pronAttrsAt(cur);
                    case 15: return pronAttrsAt(cur - 1);
                    case 16: return pronAttrsAt(cur + 1);
                    case 17: return gapAt(cur - 1, cur);
                    case 18: return gapAt(cur, cur + 1);
                    case 19: {
                        const auto v = prevPhonesVec(i);
                        return v.empty() ? std::u16string{} : v.back();
                    }
                    case 20: {
                        const auto v = prevPhonesVec(i);
                        std::u16string joined;
                        for (size_t k = 0; k < v.size(); ++k) { if (k) joined.push_back(u' '); joined.append(v[k]); }
                        return joined;
                    }
                    case 21: {
                        if (i + 1 >= words.size() || !curPhones[i + 1].has_value() || curPhones[i + 1]->empty()) return std::u16string{};
                        const auto& ph = *curPhones[i + 1];
                        std::u16string joined;
                        for (size_t k = 0; k < ph.size(); ++k) {
                            if (k) joined.push_back(u' ');
                            joined.append(phoneName(uint16_t(ph[k])));
                        }
                        return joined;
                    }
                    case 22: return uint32_t((i > 0 && words[i - 1].fcsFlag != 0) ? 1 : 0);
                    case 23: return uint32_t(w.fcsFlag != 0 ? 1 : 0);
                    case 24: return uint32_t((i + 1 < words.size() && words[i + 1].fcsFlag != 0) ? 1 : 0);
                    case 25: return textAt(cur - 2);
                    case 26: return textAt(cur + 2);
                    default: throw std::runtime_error("不支持的 FCS 属性编号");
                }
            };

            const auto rule = activeTable->findRule(uint32_t(activeKey), provider);
            if (!rule.has_value()) { results.push_back(std::move(out)); continue; }
            const auto& ruleText = std::get<std::u16string>(rule->value);
            if (ruleText.empty()) {
                curPhones[i] = std::nullopt;
                out.phones = std::nullopt;
                out.source = activeSource;
                out.ruleIndex = rule->index;
            } else {
                const auto conv = converter_->convert(ruleText, 384);
                require(conv.status == 0 && !conv.truncated && !conv.ids.empty(), "FCS 规则音素转换失败");
                std::u16string ph(conv.ids.size(), char16_t(0));
                for (size_t k = 0; k < conv.ids.size(); ++k) ph[k] = char16_t(conv.ids[k]);
                curPhones[i] = ph;
                out.phones = std::move(ph);
                out.source = activeSource;
                out.ruleIndex = rule->index;
            }
            results.push_back(std::move(out));
        }
        return results;
    }
};

} // namespace cpp_frontend
