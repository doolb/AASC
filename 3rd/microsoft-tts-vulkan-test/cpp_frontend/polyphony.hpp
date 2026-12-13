#pragma once
// 纯 C++17 原中文多音字浮点 RNN、87 中文/13 英文只读 mmap CRF、0x053e84 等长大写、
// CPhoneme 音素转换器与音素等价比较器
// 复刻 native_case.mjs、native_phone_converter.mjs、native_phone_compare.mjs、
// native_polyphony_rnn.mjs、native_rnn_writeback.mjs、native_crf.mjs、
// native_crf_context.mjs、native_crf_decode.mjs。

#include "pos_tagger.hpp"
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>
#include <unordered_map>
#include <vector>

namespace cpp_frontend {

// 原 0x053e84 全 BMP 等长大写（65,536/65,536 与 native_case.mjs 完全一致）
inline char16_t caseInsensitiveUnit(char16_t ch) {
    struct Run { uint16_t start, end; uint8_t step; int32_t delta; };
    static constexpr Run kRuns[] = {
        {97,122,1,-32},{181,181,1,743},{224,246,1,-32},{248,254,1,-32},{255,255,1,121},{257,303,2,-1},
        {305,305,1,-232},{307,311,2,-1},{314,328,2,-1},{331,375,2,-1},{378,382,2,-1},{383,383,1,-300},
        {384,384,1,195},{387,389,2,-1},{392,392,1,-1},{396,396,1,-1},{402,402,1,-1},{405,405,1,97},
        {409,409,1,-1},{410,410,1,163},{414,414,1,130},{417,421,2,-1},{424,424,1,-1},{429,429,1,-1},
        {432,432,1,-1},{436,438,2,-1},{441,441,1,-1},{445,445,1,-1},{447,447,1,56},{453,453,1,-1},
        {454,454,1,-2},{456,456,1,-1},{457,457,1,-2},{459,459,1,-1},{460,460,1,-2},{462,476,2,-1},
        {477,477,1,-79},{479,495,2,-1},{498,498,1,-1},{499,499,1,-2},{501,501,1,-1},{505,543,2,-1},
        {547,563,2,-1},{572,572,1,-1},{575,576,1,10815},{578,578,1,-1},{583,591,2,-1},{592,592,1,10783},
        {593,593,1,10780},{594,594,1,10782},{595,595,1,-210},{596,596,1,-206},{598,599,1,-205},{601,601,1,-202},
        {603,603,1,-203},{604,604,1,42319},{608,608,1,-205},{609,609,1,42315},{611,611,1,-207},{613,613,1,42280},
        {614,614,1,42308},{616,616,1,-209},{617,617,1,-211},{618,618,1,42308},{619,619,1,10743},{620,620,1,42305},
        {623,623,1,-211},{625,625,1,10749},{626,626,1,-213},{629,629,1,-214},{637,637,1,10727},{640,640,1,-218},
        {643,643,1,-218},{647,647,1,42282},{648,648,1,-218},{649,649,1,-69},{650,651,1,-217},{652,652,1,-71},
        {658,658,1,-219},{669,669,1,42261},{670,670,1,42258},{837,837,1,84},{881,883,2,-1},{887,887,1,-1},
        {891,893,1,130},{940,940,1,-38},{941,943,1,-37},{945,961,1,-32},{962,962,1,-31},{963,971,1,-32},
        {972,972,1,-64},{973,974,1,-63},{976,976,1,-62},{977,977,1,-57},{981,981,1,-47},{982,982,1,-54},
        {983,983,1,-8},{985,1007,2,-1},{1008,1008,1,-86},{1009,1009,1,-80},{1010,1010,1,7},{1011,1011,1,-116},
        {1013,1013,1,-96},{1016,1016,1,-1},{1019,1019,1,-1},{1072,1103,1,-32},{1104,1119,1,-80},{1121,1153,2,-1},
        {1163,1215,2,-1},{1218,1230,2,-1},{1231,1231,1,-15},{1233,1327,2,-1},{1377,1414,1,-48},{5112,5117,1,-8},
        {7296,7296,1,-6254},{7297,7297,1,-6253},{7298,7298,1,-6244},{7299,7300,1,-6242},{7301,7301,1,-6243},
        {7302,7302,1,-6236},{7303,7303,1,-6181},{7304,7304,1,35266},{7545,7545,1,35332},{7549,7549,1,3814},
        {7681,7829,2,-1},{7835,7835,1,-59},{7841,7935,2,-1},{7936,7943,1,8},{7952,7957,1,8},{7968,7975,1,8},
        {7984,7991,1,8},{8000,8005,1,8},{8017,8023,2,8},{8032,8039,1,8},{8048,8049,1,74},{8050,8053,1,86},
        {8054,8055,1,100},{8056,8057,1,128},{8058,8059,1,112},{8060,8061,1,126},{8064,8071,1,8},{8080,8087,1,8},
        {8096,8103,1,8},{8112,8113,1,8},{8115,8115,1,9},{8126,8126,1,-7205},{8131,8131,1,9},{8144,8145,1,8},
        {8160,8161,1,8},{8165,8165,1,7},{8179,8179,1,9},{8526,8526,1,-28},{8560,8575,1,-16},{8580,8580,1,-1},
        {9424,9449,1,-26},{11312,11358,1,-48},{11361,11361,1,-1},{11365,11365,1,-10795},{11366,11366,1,-10792},
        {11368,11372,2,-1},{11379,11379,1,-1},{11382,11382,1,-1},{11393,11491,2,-1},{11500,11502,2,-1},
        {11507,11507,1,-1},{11520,11557,1,-7264},{11559,11559,1,-7264},{11565,11565,1,-7264},{42561,42605,2,-1},
        {42625,42651,2,-1},{42787,42799,2,-1},{42803,42863,2,-1},{42874,42876,2,-1},{42879,42887,2,-1},
        {42892,42892,1,-1},{42897,42899,2,-1},{42903,42921,2,-1},{42933,42935,2,-1},{43859,43859,1,-928},
        {43888,43967,1,-38864},{65345,65370,1,-32}
    };
    const uint16_t code = uint16_t(ch);
    size_t lo = 0, hi = sizeof(kRuns) / sizeof(Run);
    while (lo < hi) {
        const size_t mid = lo + (hi - lo) / 2;
        if (code < kRuns[mid].start) hi = mid;
        else if (code > kRuns[mid].end) lo = mid + 1;
        else {
            if (kRuns[mid].step == 1 || ((code - kRuns[mid].start) % kRuns[mid].step) == 0) {
                return char16_t(int32_t(code) + kRuns[mid].delta);
            }
            return ch;
        }
    }
    return ch;
}

inline std::u16string caseInsensitiveText(std::u16string_view text) {
    std::u16string out;
    out.resize(text.size());
    for (size_t i = 0; i < text.size(); ++i) out[i] = caseInsensitiveUnit(text[i]);
    return out;
}

// 原 0dee10 / 0deda0 CPhoneme 音素名转换器
class PhoneConverter {
    struct Entry { uint16_t id; std::u16string name; std::u16string folded; };
    std::vector<Entry> entries_;
    std::unordered_map<uint16_t, std::u16string> idToName_;

    static std::u16string foldAsciiUpper(std::u16string_view s) {
        std::u16string out(s);
        for (char16_t& c : out) if (c >= u'a' && c <= u'z') c = char16_t(c - 32);
        return out;
    }

public:
    PhoneConverter() = default;

    static PhoneConverter parse(const ResourceSlice& bytes) {
        const auto defs = parseNativePhoneDefinitions(bytes);
        PhoneConverter pc;
        pc.idToName_ = defs;
        // 按原始 PhoneDefs 顺序（每 52 字节一条）保留，保证二分表顺序与原 DLL 一致
        const uint32_t count = bytes.u32(4);
        pc.entries_.reserve(count);
        for (size_t at = 8; at + 52 <= bytes.size; at += 52) {
            const uint16_t id = bytes.u16(at);
            auto it = defs.find(id);
            require(it != defs.end(), "PhoneDefs 缺少名称");
            std::u16string folded = foldAsciiUpper(it->second);
            if (!pc.entries_.empty()) require(pc.entries_.back().folded <= folded, "PhoneDefs 未按大写排序");
            pc.entries_.push_back({id, it->second, std::move(folded)});
        }
        return pc;
    }

    static PhoneConverter load(const LanguageResources& container) {
        const auto slice = container.find("4b58a5296f5a4d4dbc817b524468fe8c", "641b3f15ac812e4c8eab132a1aef81c3", 65536);
        require(bool(slice), "缺少 PhoneDefs 资源");
        return parse(slice);
    }

    std::optional<uint16_t> lookup(std::u16string_view name) const {
        const std::u16string key = foldAsciiUpper(name);
        size_t start = 0, len = entries_.size();
        while (len > 0) {
            const size_t half = len / 2;
            const size_t mid = start + half;
            if (entries_[mid].folded == key) return entries_[mid].id;
            if (key < entries_[mid].folded) len = half;
            else { start = mid + 1; len -= half + 1; }
        }
        return std::nullopt;
    }

    const std::u16string* nameOf(uint16_t id) const {
        auto it = idToName_.find(id);
        return it == idToName_.end() ? nullptr : &it->second;
    }

    struct ConvertResult {
        uint32_t status = 0; // 0=OK, 0x80048016=未知音素
        std::vector<uint16_t> ids;
        bool truncated = false;
    };

    ConvertResult convert(std::u16string_view text, size_t capacity = 385) const {
        require(capacity >= 1 && capacity <= 4096, "音素转换容量无效");
        ConvertResult out{};
        size_t at = 0;
        while (at < text.size()) {
            while (at < text.size() && isTnSpace(uint16_t(text[at]))) ++at;
            if (at == text.size()) break;
            const size_t start = at;
            while (at < text.size() && !isTnSpace(uint16_t(text[at]))) ++at;
            if (at - start > 19) return {0x80048016u, std::move(out.ids), false};
            const auto id = lookup(text.substr(start, at - start));
            if (!id.has_value()) return {0x80048016u, std::move(out.ids), false};
            if (out.ids.size() >= capacity - 1) return {0u, std::move(out.ids), true};
            out.ids.push_back(*id);
        }
        return out;
    }
};

// 原 1737a0 音素等价比较器
class PhoneComparator {
    std::unordered_map<uint16_t, uint32_t> flags_;
    uint32_t flagOf(uint16_t id) const {
        if (id == 0) return 0;
        auto it = flags_.find(id);
        require(it != flags_.end(), "未知音素 ID");
        return it->second;
    }
public:
    PhoneComparator() = default;

    static PhoneComparator load(const LanguageResources& container) {
        const auto slice = container.find("4b58a5296f5a4d4dbc817b524468fe8c", "641b3f15ac812e4c8eab132a1aef81c3", 65536);
        require(bool(slice), "缺少 PhoneDefs 资源");
        (void)parseNativePhoneDefinitions(slice);
        PhoneComparator pc;
        for (size_t at = 8; at + 52 <= slice.size; at += 52) {
            pc.flags_[slice.u16(at)] = slice.u32(at + 48);
        }
        return pc;
    }

    bool matches(const std::vector<uint16_t>& left, const std::vector<uint16_t>& right, bool strict = false) const {
        size_t i = 0, j = 0;
        while (i < left.size() || j < right.size()) {
            const uint16_t a = i < left.size() ? left[i] : 0;
            const uint16_t b = j < right.size() ? right[j] : 0;
            if (!strict) {
                const bool skipA = (flagOf(a) & 0x30000000u) != 0;
                const bool skipB = (flagOf(b) & 0x30000000u) != 0;
                if (skipA) ++i;
                if (skipB) ++j;
                if (skipA || skipB) continue;
            }
            if (a != b && !((flagOf(a) & 0x40000000u) && (flagOf(b) & 0x40000000u))) return false;
            ++i;
            ++j;
        }
        return true;
    }
};

// 原中文多音字浮点 RNN（44 字节门槛头 + 共享只读 RnnModel）
class PolyphonyRnn {
    std::unordered_map<std::u16string, float> thresholds_;
    RnnModel model_;

public:
    PolyphonyRnn() = default;

    static PolyphonyRnn load(const LanguageResources& zhContainer) {
        const auto bytes = zhContainer.find("861fe06da80d234a830b3730f0325198", "2b8289ed982de94cb1e786809e76e276", 16 * 1024 * 1024);
        require(bool(bytes) && bytes.size >= 32, "缺少中文多音字 RNN 资源");
        const uint32_t modelOffset = bytes.u32(0);
        const uint32_t count = bytes.u32(4);
        const size_t strings = 8 + size_t(count) * 8;
        require(count <= 256 && strings <= modelOffset && modelOffset <= bytes.size - 128, "多音字 RNN 头无效");
        PolyphonyRnn out;
        for (uint32_t i = 0; i < count; ++i) {
            const float th = bytes.f32(8 + size_t(i) * 4);
            const uint32_t off = bytes.u32(8 + size_t(count) * 4 + size_t(i) * 4);
            require(std::isfinite(th) && th > 0.0f && th <= 1.0f && (off % 2) == 0 && strings + off < modelOffset,
                    "多音字 RNN 门槛无效");
            size_t end = strings + off;
            while (end + 2 <= modelOffset && bytes.u16(end) != 0) end += 2;
            require(end + 2 <= modelOffset && end - (strings + off) <= 128, "多音字 RNN 词条终止无效");
            out.thresholds_[bytes.utf16(strings + off, end - (strings + off))] = th;
        }
        out.model_ = RnnModel::parse(bytes.sub(modelOffset, bytes.size - modelOffset), true);
        return out;
    }

    const std::unordered_map<std::u16string, float>& thresholds() const { return thresholds_; }
    const RnnModel& model() const { return model_; }

    std::vector<RnnPrediction> predictDetails(const std::vector<std::u16string>& words) const {
        return model_.predictDetails(words);
    }

    // 原 12d2e0 候选门槛过滤
    std::optional<std::u16string> selectCandidate(const std::u16string& word, const RnnPrediction& pred) const {
        auto it = thresholds_.find(word);
        if (it == thresholds_.end() || it->second == 0.0f) return std::nullopt;
        if (pred.label == u"UNI" || pred.label == u"uni" || pred.label == u"O" || pred.label == u"o") return std::nullopt;
        if (pred.confidence < it->second) return std::nullopt;
        std::u16string out = pred.label;
        for (char16_t& c : out) if (c == u'%') c = u' ';
        return out;
    }
};

// 原 12c80c 东亚按 UTF-16 拆字展开
struct PolyphonyFlatInput {
    std::vector<std::u16string> symbols;
    std::vector<std::pair<size_t, size_t>> spans; // (start, count)
};

struct PolyphonyTokenDesc {
    std::u16string text;
    uint16_t language = 0x804;
    uint16_t kind = 0;
};

inline PolyphonyFlatInput flattenPolyphonyTokens(const std::vector<PolyphonyTokenDesc>& tokens) {
    PolyphonyFlatInput out;
    out.spans.reserve(tokens.size());
    const auto isCharLang = [](uint16_t l) {
        return l == 0x404 || l == 0x411 || l == 0x412 || l == 0x804 || l == 0xc04 || l == 0xd04 || l == 0xe04;
    };
    const auto upperAscii = [](std::u16string s) {
        for (char16_t& c : s) if (c >= u'a' && c <= u'z') c = char16_t(c - 32);
        return s;
    };
    for (const auto& tok : tokens) {
        const size_t start = out.symbols.size();
        if (tok.kind != 3) {
            if (isCharLang(tok.language)) {
                for (char16_t ch : tok.text) {
                    char16_t up = (ch >= u'a' && ch <= u'z') ? char16_t(ch - 32) : ch;
                    out.symbols.emplace_back(1, up);
                }
            } else {
                out.symbols.push_back(upperAscii(tok.text));
            }
        }
        out.spans.emplace_back(start, out.symbols.size() - start);
    }
    return out;
}

// 原 12cce0 RNN 发音回填（优先词典等价候选，精确 MISS 直接用 RNN 结果）
struct RnnWritebackResult {
    uint32_t status = 0;
    uint32_t source = 0;
    std::vector<uint16_t> ids;
    bool written = false;
    std::optional<size_t> candidateIndex;
    bool fallback = false;
};

inline RnnWritebackResult writeRnnPronunciation(const std::vector<uint16_t>& modelIds,
                                                uint32_t initialSource,
                                                const std::vector<uint16_t>& initialIds,
                                                const Lexicon& lexicon,
                                                const std::u16string& wordText,
                                                const PhoneComparator& comparator) {
    RnnWritebackResult res{0, initialSource, initialIds, false, std::nullopt, false};
    const auto writeIds = [&](const std::vector<uint16_t>& ids) {
        if (initialSource != 20) {
            res.source = 21;
            res.ids = ids;
            res.written = true;
        }
    };
    const auto records = lexicon.lookup(wordText);
    if (!records.has_value()) {
        res.fallback = true;
        writeIds(modelIds);
        return res;
    }
    const auto prons = expandNativePronunciations(records, [&](uint32_t g) { return lexicon.attributeGroup(g); });
    for (size_t i = 0; i < prons.size(); ++i) {
        std::vector<uint16_t> cand(prons[i].phones.size());
        for (size_t k = 0; k < cand.size(); ++k) cand[k] = uint16_t(prons[i].phones[k]);
        if (comparator.matches(modelIds, cand)) {
            res.candidateIndex = i;
            writeIds(cand);
            break;
        }
    }
    return res;
}

// 原只读 mmap 单 CRF 模型（权重留在 mmap，零 11.6 MB 堆拷贝）
class CrfModel {
    ResourceSlice bytes_;
    uint16_t language_ = 0;
    std::vector<std::u16string> labels_;
    std::vector<std::u16string> templates_;
    VocabTrie trie_;
    size_t unigramStart_ = 0;
    size_t bigramStart_ = 0;
    size_t stringsStart_ = 0;
    float scale_ = 1.0f;

public:
    CrfModel() = default;

    static CrfModel parse(const ResourceSlice& bytes) {
        require(bytes && bytes.size >= 68, "CRF 模型切片无效");
        static const uint8_t kMagic[20] = {
            0x54,0x44,0x00,0x00,0x43,0x0d,0x5c,0x0d,0x7b,0xbd,
            0xd7,0x40,0x9a,0x9c,0x26,0x6b,0x31,0x96,0x9f,0xdd
        };
        require(std::memcmp(bytes.data, kMagic, 20) == 0 &&
                bytes.u32(20) + 20 == bytes.size &&
                std::memcmp(bytes.data + 28, "CRF\0", 4) == 0 &&
                bytes.u32(32) == 100, "CRF 模型魔数或版本无效");

        CrfModel m;
        m.bytes_ = bytes;
        m.language_ = bytes.u16(24);
        const uint32_t strings = bytes.u32(36);
        const uint32_t stringBytes = bytes.u32(40);
        const uint32_t labelCount = bytes.u32(44);
        const uint32_t templateCount = bytes.u32(48);
        const uint32_t trieBytes = bytes.u32(52);
        const uint32_t unigramBytes = bytes.u32(56);
        const uint32_t bigramBytes = bytes.u32(60);
        m.scale_ = bytes.f32(64);
        const size_t trieStart = 68 + size_t(labelCount + templateCount) * 4;
        m.unigramStart_ = trieStart + trieBytes;
        m.bigramStart_ = m.unigramStart_ + unigramBytes;
        m.stringsStart_ = strings;
        require(labelCount > 0 && labelCount <= 256 && templateCount <= 4096 &&
                m.bigramStart_ + bigramBytes == strings && strings + stringBytes == bytes.size,
                "CRF 模型布局无效");

        const auto readStr = [&](uint32_t off) {
            require((off % 2) == 0 && off < stringBytes, "CRF 字符串偏移无效");
            size_t end = strings + off;
            while (end + 2 <= bytes.size && bytes.u16(end) != 0) end += 2;
            require(end + 2 <= bytes.size && end > strings + off, "CRF 字符串终止无效");
            return bytes.utf16(strings + off, end - (strings + off));
        };
        m.labels_.reserve(labelCount);
        for (uint32_t i = 0; i < labelCount; ++i) m.labels_.push_back(readStr(bytes.u32(68 + size_t(i) * 4)));
        m.templates_.reserve(templateCount);
        for (uint32_t i = 0; i < templateCount; ++i) m.templates_.push_back(readStr(bytes.u32(68 + size_t(labelCount + i) * 4)));
        m.trie_ = VocabTrie::parse(bytes.sub(trieStart, trieBytes));
        return m;
    }

    const std::vector<std::u16string>& labels() const { return labels_; }
    const std::vector<std::u16string>& templates() const { return templates_; }
    uint32_t featureCount() const { return trie_.count(); }

    int32_t featureIndex(std::u16string_view text) const {
        const auto res = trie_.lookup(text);
        return (res.index >= 0 && res.matched == text.size()) ? res.index : -1;
    }

    float scoreUnigram(const std::vector<int32_t>& indices, size_t label) const {
        const size_t lc = labels_.size();
        float sum = 0.0f;
        for (int32_t idx : indices) {
            if (idx < 0) continue;
            const size_t at = unigramStart_ + (size_t(idx) * lc + label) * 4;
            sum = sum + bytes_.f32(at);
        }
        return sum * scale_;
    }
};

// 原 CRF 模型目录（87 中文 / 13 英文）
class CrfModelSet {
    std::unordered_map<std::u16string, CrfModel> models_;
public:
    CrfModelSet() = default;

    static CrfModelSet load(const LanguageResources& container) {
        const auto bytes = container.find("b9779fd4828960489d5d55919cf4f54e", "7f5d133e108b14438690ddd7df4eb5bc", 32 * 1024 * 1024);
        require(bool(bytes) && bytes.size >= 12, "缺少 CRF 模型目录资源");
        const uint32_t strings = bytes.u32(0), base = bytes.u32(4), count = bytes.u32(8);
        require(count > 0 && count <= 256 && base >= 12 + count * 8 && strings > base && strings < bytes.size,
                "CRF 模型目录头无效");
        CrfModelSet out;
        out.models_.reserve(count * 2);
        for (uint32_t i = 0; i < count; ++i) {
            const size_t start = base + bytes.u32(12 + size_t(i) * 4);
            const size_t end = (i + 1 < count) ? (base + bytes.u32(16 + size_t(i) * 4)) : strings;
            const size_t nameStart = strings + bytes.u32(12 + size_t(count + i) * 4);
            size_t nameEnd = nameStart;
            while (nameEnd + 2 <= bytes.size && bytes.u16(nameEnd) != 0) nameEnd += 2;
            const std::u16string name = bytes.utf16(nameStart, nameEnd - nameStart);
            const size_t declared = bytes.u32(start + 20) + 20;
            require(declared >= 68 && declared <= end - start, "CRF 子模型长度无效");
            out.models_.emplace(name, CrfModel::parse(bytes.sub(start, declared)));
        }
        return out;
    }

    size_t size() const { return models_.size(); }
    const CrfModel* find(const std::u16string& name) const {
        auto it = models_.find(name);
        return it == models_.end() ? nullptr : &it->second;
    }
};

// 原多音字 CRF 单词上下文解码与 0.6 阈值回填
struct CrfPrediction {
    size_t index = 0;
    std::u16string label;
    float confidence = 0.0f;
    std::vector<float> scores;
};

inline CrfPrediction predictCrfWord(const CrfModel& model,
                                    const std::vector<std::u16string>& words,
                                    size_t index,
                                    const std::vector<std::u16string>* prefolded = nullptr) {
    require(!words.empty() && index < words.size(), "CRF 词链索引无效");
    // 1. 跨词前/后 3 个 UTF-16 码元
    std::u16string prev3, next3;
    for (int64_t at = int64_t(index) - 1; at >= 0 && prev3.size() < 3; --at) {
        const auto& w = words[size_t(at)];
        for (int64_t ch = int64_t(w.size()) - 1; ch >= 0 && prev3.size() < 3; --ch) prev3.push_back(w[size_t(ch)]);
    }
    while (prev3.size() < 3) prev3.push_back(u'^');
    for (size_t at = index + 1; at < words.size() && next3.size() < 3; ++at) {
        const auto& w = words[at];
        for (size_t ch = 0; ch < w.size() && next3.size() < 3; ++ch) next3.push_back(w[ch]);
    }
    while (next3.size() < 3) next3.push_back(u'^');

    std::vector<std::u16string> localFolded;
    const std::vector<std::u16string>* folded = prefolded;
    if (!folded) {
        localFolded.reserve(words.size());
        for (const auto& w : words) localFolded.push_back(caseInsensitiveText(w));
        folded = &localFolded;
    }

    const auto evalAttr = [&](std::u16string_view name) -> std::u16string {
        // Token.PreviousCharacters.GetCharacter(k) / Token.NextCharacters.GetCharacter(k)
        static constexpr std::u16string_view kPrevChar = u"Token.PreviousCharacters.GetCharacter(";
        static constexpr std::u16string_view kNextChar = u"Token.NextCharacters.GetCharacter(";
        if (name.size() == kPrevChar.size() + 2 && name.substr(0, kPrevChar.size()) == kPrevChar && name.back() == u')') {
            const size_t k = size_t(name[kPrevChar.size()] - u'0');
            return std::u16string(1, prev3[k]);
        }
        if (name.size() == kNextChar.size() + 2 && name.substr(0, kNextChar.size()) == kNextChar && name.back() == u')') {
            const size_t k = size_t(name[kNextChar.size()] - u'0');
            return std::u16string(1, next3[k]);
        }
        // Token.(PrevToken.|NextToken.){1,3}CaseInsensitiveText
        int offset = 0;
        if (name == u"Token.PrevToken.CaseInsensitiveText") offset = -1;
        else if (name == u"Token.PrevToken.PrevToken.CaseInsensitiveText") offset = -2;
        else if (name == u"Token.PrevToken.PrevToken.PrevToken.CaseInsensitiveText") offset = -3;
        else if (name == u"Token.NextToken.CaseInsensitiveText") offset = 1;
        else if (name == u"Token.NextToken.NextToken.CaseInsensitiveText") offset = 2;
        else if (name == u"Token.NextToken.NextToken.NextToken.CaseInsensitiveText") offset = 3;
        else throw std::runtime_error("原CRF上下文属性尚未实现");
        const int64_t at = int64_t(index) + offset;
        if (at >= 0 && at < int64_t(words.size())) return (*folded)[size_t(at)];
        const int64_t boundary = at < 0 ? at : at - int64_t(words.size() - 1);
        if (boundary == -1) return u"_B-1";
        if (boundary == -2) return u"_B-2";
        if (boundary == 1) return u"_B+1";
        if (boundary == 2) return u"_B+2";
        return u"_B";
    };

    std::vector<int32_t> featIndices;
    featIndices.reserve(model.templates().size());
    for (const auto& tpl : model.templates()) {
        const size_t colon = tpl.find(u':');
        require(colon != std::u16string::npos && tpl[0] == u'U', "原CRF模板格式尚未实现");
        std::u16string feat = tpl.substr(0, colon + 1);
        size_t pos = colon + 1;
        bool first = true;
        while (pos <= tpl.size()) {
            const size_t slash = tpl.find(u'/', pos);
            const std::u16string_view part = (slash == std::u16string::npos)
                ? std::u16string_view(tpl).substr(pos)
                : std::u16string_view(tpl).substr(pos, slash - pos);
            if (!first) feat.push_back(u'/');
            first = false;
            feat.append(evalAttr(part));
            if (slash == std::u16string::npos) break;
            pos = slash + 1;
        }
        featIndices.push_back(model.featureIndex(feat));
    }

    const size_t lc = model.labels().size();
    std::vector<float> scores(lc);
    for (size_t i = 0; i < lc; ++i) scores[i] = model.scoreUnigram(featIndices, i);

    size_t best = 0;
    float partition = scores[0];
    for (size_t i = 1; i < lc; ++i) {
        const float v = scores[i];
        const float mx = std::max(partition, v);
        const float delta = std::min(partition, v) - mx;
        partition = (delta <= -50.0f) ? mx : float(double(mx) + std::log(1.0 + std::exp(double(delta))));
        if (v > scores[best]) best = i;
    }
    const float conf = float(std::exp(double(float(scores[best] - partition))));
    return {best, model.labels()[best], conf, std::move(scores)};
}

inline std::optional<std::u16string> selectCrfPronunciation(const CrfPrediction& pred) {
    if (double(pred.confidence) <= 0.6) return std::nullopt;
    std::u16string out = pred.label;
    for (char16_t& c : out) if (c == u'%') c = u' ';
    return out;
}

inline bool acceptsPolyphonyScope(std::optional<std::u16string_view> taggerScope,
                                  std::optional<std::u16string_view> wordScope,
                                  bool hasSpecializedModel) {
    const bool hasWord = wordScope.has_value() && !wordScope->empty();
    const std::optional<std::u16string_view> actual = hasWord ? wordScope : std::nullopt;
    if (taggerScope == actual) return true;
    if (!taggerScope.has_value() || *taggerScope != u"general") return false;
    if (hasWord && (*wordScope == u"general" || *wordScope == u"none")) return true;
    if (hasWord && *wordScope == u"name") return false;
    return !hasSpecializedModel;
}

} // namespace cpp_frontend
