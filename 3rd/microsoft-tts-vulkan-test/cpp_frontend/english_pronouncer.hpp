#pragma once
// 纯 C++17 英文全链路发音器：LTS 决策树 + 32 候选束搜索（原 ucrtbase qsort）、
// 音节化、拼读表、词形变换与复合词切分、37 规则大小写网络、混语词典与音素映射
// 复刻 native_lts.mjs、native_syllables.mjs、native_spellout.mjs、native_english_morphology*.mjs、
// native_compound_*.mjs、native_case_network.mjs、native_case_pronouncer.mjs、
// native_mixlingual_*.mjs、native_phone_mapping.mjs、native_english_word_encoder.mjs。

#include "chinese_tone.hpp"
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>
#include <unordered_map>
#include <unordered_set>
#include <vector>

namespace cpp_frontend {

// 原英文音素名到晓晓声学音素名映射（与 english_frontend.mjs nativeEnglishToPhones 一致）
inline std::vector<std::string> nativeEnglishToAcousticPhones(const std::vector<std::string>& names) {
    static const std::unordered_map<std::string, std::pair<std::string, bool>> kMap = {
        {"AA",{"aa",true}},{"AE",{"ae",true}},{"AH",{"ah",true}},{"AO",{"ao",true}},
        {"AW",{"aw",true}},{"AX",{"ax",true}},{"AY",{"ay",true}},{"EH",{"eh",true}},
        {"ER",{"er",true}},{"EY",{"ey",true}},{"IH",{"ih",true}},{"IY",{"iy",true}},
        {"OW",{"ow",true}},{"OY",{"oy",true}},{"UH",{"uh",true}},{"UW",{"uw",true}},
        {"B",{"b",false}},{"CH",{"tsh",false}},{"D",{"dd",false}},{"DH",{"dh",false}},
        {"F",{"ff",false}},{"G",{"gg",false}},{"H",{"hh",false}},{"JH",{"jh",false}},
        {"K",{"kk",false}},{"L",{"l",false}},{"M",{"m",false}},{"N",{"n",false}},
        {"NG",{"ng",false}},{"P",{"ph",false}},{"R",{"rr",false}},{"S",{"s",false}},
        {"SH",{"ssh",false}},{"T",{"tt",false}},{"TH",{"th",false}},{"V",{"v",false}},
        {"W",{"wu",false}},{"Y",{"yi",false}},{"Z",{"zz",false}},{"ZH",{"zzh",false}}
    };
    struct Item { std::string phone; bool vowel = false; };
    std::vector<Item> items;
    for (const auto& raw : names) {
        if (raw == "-" || raw == "&") { items.push_back({raw == "-" ? "-" : "br1", false}); continue; }
        if (raw == "1" || raw == "2") {
            require(!items.empty() && items.back().vowel, "原英文发音重音位置无效");
            items.back().phone.push_back(raw[0]);
            continue;
        }
        std::string base = raw;
        char stress = 0;
        if (!base.empty() && (base.back() == '1' || base.back() == '2')) { stress = base.back(); base.pop_back(); }
        for (char& c : base) if (c >= 'a' && c <= 'z') c = char(c - 32);
        auto it = kMap.find(base);
        require(it != kMap.end() && (!stress || it->second.second), "原英文发音包含未映射音素");
        std::string p = it->second.first;
        if (stress) p.push_back(stress);
        items.push_back({std::move(p), it->second.second});
    }
    std::vector<std::string> out;
    out.reserve(items.size());
    for (auto& it : items) out.push_back(std::move(it.phone));
    return out;
}

// 词形判定（拉丁/希腊字母，与 native_english_word_text.mjs 一致）
inline bool isLatinChar(uint16_t c) {
    return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') ||
           (c >= 0x00c0 && c <= 0x00d6) || (c >= 0x00d8 && c <= 0x00f6) ||
           (c >= 0x00f8 && c <= 0x024f) || (c >= 0x1e00 && c <= 0x1eff) ||
           (c >= 0x2c60 && c <= 0x2c7f) || (c >= 0xa720 && c <= 0xa7ff) ||
           (c >= 0xfb00 && c <= 0xfb06);
}
inline bool isGreekChar(uint16_t c) {
    return (c >= 0x0370 && c <= 0x03ff && c != 0x0374 && c != 0x0375 && c != 0x037e && c != 0x0384 && c != 0x0385 && c != 0x0387) ||
           (c >= 0x1f00 && c <= 0x1fff);
}
inline bool isCombiningMark(uint16_t c) { return (c >= 0x0300 && c <= 0x036f); }

inline bool isEnglishPronunciationWord(std::u16string_view text) {
    if (text.empty() || text.size() > 127) return false;
    bool needBase = true;
    for (size_t i = 0; i < text.size(); ++i) {
        const uint16_t c = uint16_t(text[i]);
        if (isLatinChar(c)) { needBase = false; }
        else if (isCombiningMark(c)) { if (needBase) return false; }
        else if (c == '\'' || c == '-') { if (needBase) return false; needBase = true; }
        else return false;
    }
    return !needBase;
}

inline bool isEnglishPosWord(std::u16string_view text) {
    if (text.empty() || text.size() > 127) return false;
    bool needBase = true;
    for (size_t i = 0; i < text.size(); ++i) {
        const uint16_t c = uint16_t(text[i]);
        if (isLatinChar(c) || isGreekChar(c)) { needBase = false; }
        else if (isCombiningMark(c)) { if (needBase) return false; }
        else if (c == '\'') { if (needBase) return false; needBase = true; }
        else return false;
    }
    return !needBase;
}

// 原音素映射表（Native / en-US）与反查后端名
class BackendPhoneMapping {
    std::unordered_map<uint16_t, uint16_t> nativeMap_;
    std::unordered_map<uint16_t, uint16_t> enMap_;
    std::unordered_map<uint16_t, std::string> backendToName_;

    static std::vector<std::pair<uint16_t, uint16_t>> parsePairs(const TnNetwork& net, bool isEn) {
        const std::u16string name = isEn ? u"PhoneMapping_en-US" : u"PhoneMapping_Frontend2Backend";
        const std::u16string scope = isEn ? u"en-US" : u"Native";
        uint32_t targetRule = 0xffffffffu;
        for (uint32_t r = 0; r < net.counts()[0]; ++r) {
            const auto info = net.ruleOutput(r);
            if (info.name == name && info.scope == scope) { targetRule = r; break; }
        }
        require(targetRule != 0xffffffffu, "缺少音素映射规则");
        std::vector<std::pair<uint16_t, uint16_t>> pairs;
        std::vector<TnLiteralMatch> matches;
        for (uint32_t code = 0x1000; code <= 0x1200; ++code) {
            const char16_t ch = char16_t(code);
            net.matchLiterals(targetRule, 0, std::u16string_view(&ch, 1), 0, matches);
            if (matches.empty()) continue;
            require(matches.size() == 1 && matches[0].consumed == 1 && matches[0].target == 65535, "音素映射弧无效");
            const uint32_t grp = net.outputGroupForArc(targetRule, matches[0].arc);
            const auto out = net.outputGroup(grp, std::u16string_view(&ch, 1), 0, 1);
            require(out.type == 0 && out.text.size() == 1 && out.text[0] >= 0x1000, "音素映射输出无效");
            const uint16_t inId = uint16_t((code + 0xf000u) & 0xffffu);
            const uint16_t outId = uint16_t((uint32_t(out.text[0]) + 0xf000u) & 0xffffu);
            if (isEn) pairs.emplace_back(inId, outId);
            else pairs.emplace_back(outId, inId);
        }
        require(!pairs.empty(), "音素映射表为空");
        return pairs;
    }

    static std::string toLowerAscii(const std::u16string& s) {
        std::string out(s.size(), '\0');
        for (size_t i = 0; i < s.size(); ++i) {
            char c = char(s[i] & 0xff);
            if (c >= 'A' && c <= 'Z') c = char(c + 32);
            out[i] = c;
        }
        return out;
    }

public:
    BackendPhoneMapping() = default;

    static BackendPhoneMapping load(const LanguageResources& zhContainer,
                                    const PhoneConverter& zhConv,
                                    const PhoneConverter& enConv) {
        const auto bytes = zhContainer.find("5bb4a3fe01e9f1408e0b20e5466aa361", "01078deafdb34642983625c15b96230d", 1024 * 1024);
        require(bool(bytes), "缺少音素映射资源");
        const TnNetwork net = TnNetwork::parse(bytes, false, 0);
        BackendPhoneMapping out;
        std::unordered_map<uint16_t, std::unordered_set<std::string>> names;
        for (const auto& [src, dst] : parsePairs(net, false)) {
            out.nativeMap_[src] = dst;
            if (const auto* nm = zhConv.nameOf(src)) names[dst].insert(toLowerAscii(*nm));
        }
        for (const auto& [src, dst] : parsePairs(net, true)) {
            out.enMap_[src] = dst;
            if (const auto* nm = enConv.nameOf(src)) {
                std::string lo = toLowerAscii(*nm);
                if (lo != "-" && lo != "&" && lo != "1" && lo != "2") {
                    try {
                        auto conv = nativeEnglishToAcousticPhones({lo});
                        if (conv.size() == 1) lo = conv[0];
                    } catch (...) {}
                }
                names[dst].insert(lo);
            }
        }
        for (const auto& [bid, set] : names) {
            if (set.size() == 1) out.backendToName_[bid] = *set.begin();
        }
        return out;
    }

    std::optional<std::string> resolveBackendName(uint16_t backendId) const {
        auto it = backendToName_.find(backendId);
        return it == backendToName_.end() ? std::nullopt : std::optional<std::string>(it->second);
    }

    std::vector<uint16_t> convertEn(const std::vector<uint16_t>& ids) const {
        std::vector<uint16_t> out;
        out.reserve(ids.size());
        for (uint16_t id : ids) {
            auto it = enMap_.find(id);
            require(it != enMap_.end(), "缺少英文到后端音素映射");
            out.push_back(it->second);
        }
        return out;
    }
};

// 原 ZhCN.mixlingual.dat 混语词典（精确属性 80）
class MixlingualLexicon {
    std::optional<Lexicon> lex_;
public:
    MixlingualLexicon() = default;
    static MixlingualLexicon load(const std::string& modelDir) {
        MixlingualLexicon out;
        const auto bytes = loadLanguageResource(modelDir, "ZhCN.mixlingual.dat",
            "461fd77bb1e76445adee81354818a303", "029ca9f9906586459eb4457690c1a3c4", 32 * 1024 * 1024);
        if (bytes) out.lex_.emplace(bytes);
        return out;
    }
    std::optional<std::vector<uint16_t>> lookup(const std::u16string& word) const {
        if (!lex_.has_value()) return std::nullopt;
        const auto prons = lex_->pronunciations(word);
        const auto sel = selectNativePronunciation(prons, 80);
        if (!sel.has_value() || sel->empty()) return std::nullopt;
        std::vector<uint16_t> out(sel->size());
        for (size_t i = 0; i < sel->size(); ++i) out[i] = uint16_t((*sel)[i]);
        return out;
    }
};

// 原英文 LTS 决策树 + 32 候选束搜索（只读 mmap + 原 ucrtbase qsort）
class NativeLts {
    struct BitSetTable { uint32_t count = 0; uint32_t width = 0; ResourceSlice data; };
    struct Tree { ResourceSlice nodes, distributions, questions; };

    std::vector<char16_t> graphemes_;
    std::vector<std::string> labels_;
    std::array<BitSetTable, 2> sets_;
    uint32_t conditionCount_ = 0;
    ResourceSlice conditions_;
    std::vector<Tree> trees_;
    std::unordered_map<char16_t, uint32_t> alphabet_;

    struct Candidate { float prob = 0.0f; std::vector<uint16_t> gen; };

    static void sortCandidates(std::vector<Candidate>& vals) {
        if (vals.size() <= 1) return;
        const auto cmp = [&](int64_t l, int64_t r) {
            const float diff = vals[size_t(r)].prob - vals[size_t(l)].prob;
            return diff < 0.0f ? -1 : (diff > 0.0f ? 1 : 0);
        };
        auto qsortRec = [&](auto&& self, int64_t low, int64_t high) -> void {
            if (high <= low) return;
            if (high - low < 8) {
                for (int64_t last = high; last > low; --last) {
                    int64_t worst = low;
                    for (int64_t i = low + 1; i <= last; ++i) if (cmp(i, worst) > 0) worst = i;
                    std::swap(vals[size_t(last)], vals[size_t(worst)]);
                }
                return;
            }
            int64_t mid = low + (high - low + 1) / 2;
            if (cmp(low, mid) > 0) std::swap(vals[size_t(low)], vals[size_t(mid)]);
            if (cmp(low, high) > 0) std::swap(vals[size_t(low)], vals[size_t(high)]);
            if (cmp(mid, high) > 0) std::swap(vals[size_t(mid)], vals[size_t(high)]);
            int64_t left = low + 1, right = high - 1;
            while (true) {
                while (left <= right && (left == mid || cmp(left, mid) <= 0)) ++left;
                while (right != mid && cmp(right, mid) > 0) --right;
                if (right < left) break;
                std::swap(vals[size_t(left)], vals[size_t(right)]);
                if (right == mid) mid = left;
                ++left; --right;
            }
            while (low < right && (right == mid || cmp(right, mid) == 0)) --right;
            self(self, low, right);
            self(self, left, high);
        };
        qsortRec(qsortRec, 0, int64_t(vals.size()) - 1);
    }

public:
    NativeLts() = default;

    static NativeLts load(const LanguageResources& enContainer) {
        const auto bytes = enContainer.find("cfef4aac8c6db148af0ebeb0e640bae7", "ec2583d1a8f006488c662ec22a4752da", 4 * 1024 * 1024);
        require(bool(bytes) && bytes.size >= 32, "缺少英文 LTS 资源");
        NativeLts lts;
        size_t pos = 0;
        const auto block = [&]() -> std::pair<size_t, size_t> {
            const size_t start = pos, sz = bytes.u32(start);
            require(sz >= 8 && (sz % 4) == 0 && start + sz <= bytes.size, "LTS 块无效");
            pos += sz;
            return {start, pos};
        };
        const auto readStrings = [&]() {
            const auto [start, end] = block();
            const uint32_t count = bytes.u32(start + 4);
            const uint32_t sz = bytes.u32(start + 8 + size_t(count) * 4);
            const size_t data = start + 12 + size_t(count) * 4;
            std::vector<std::u16string> out;
            out.reserve(count);
            for (uint32_t i = 0; i < count; ++i) {
                const size_t off = size_t(bytes.u32(start + 8 + size_t(i) * 4)) * 2;
                size_t last = data + off;
                while (last + 2 <= data + sz && bytes.u16(last) != 0) last += 2;
                out.push_back(bytes.utf16(data + off, last - (data + off)));
            }
            return out;
        };
        const auto gStrs = readStrings();
        const auto lStrs = readStrings();
        lts.graphemes_.reserve(gStrs.size());
        for (size_t i = 0; i < gStrs.size(); ++i) {
            require(gStrs[i].size() == 1, "LTS 字母长度无效");
            lts.graphemes_.push_back(gStrs[i][0]);
            lts.alphabet_[gStrs[i][0]] = uint32_t(i);
        }
        lts.labels_.reserve(lStrs.size());
        for (const auto& s : lStrs) {
            std::string asc(s.size(), '\0');
            for (size_t i = 0; i < s.size(); ++i) asc[i] = char(s[i] & 0xff);
            lts.labels_.push_back(std::move(asc));
        }
        for (size_t s = 0; s < 2; ++s) {
            const uint32_t cnt = bytes.u32(pos), w = bytes.u32(pos + 4);
            const size_t len = size_t(cnt) * w * 4;
            lts.sets_[s] = {cnt, w, bytes.sub(pos + 8, len)};
            pos += 8 + len;
        }
        const auto [cStart, cEnd] = block();
        lts.conditionCount_ = bytes.u32(cStart + 4);
        lts.conditions_ = bytes.sub(cStart + 8, size_t(lts.conditionCount_) * 2);
        lts.trees_.resize(gStrs.size());
        for (size_t letter = 1; letter < gStrs.size(); ++letter) {
            const auto [start, end] = block();
            const uint32_t cnt = bytes.u32(start + 4);
            const size_t nBytes = size_t(cnt) * 4;
            const uint32_t dBytes = bytes.u32(start + 8 + nBytes);
            const uint32_t qBytes = bytes.u32(start + 12 + nBytes + dBytes);
            lts.trees_[letter] = {
                bytes.sub(start + 8, nBytes),
                bytes.sub(start + 12 + nBytes, dBytes),
                bytes.sub(start + 16 + nBytes + dBytes, qBytes)
            };
        }
        require(pos == bytes.size, "LTS 尾部多余字节");
        return lts;
    }

    std::vector<std::string> pronounceTokens(std::u16string_view word) const {
        require(!word.empty() && word.size() <= 127, "LTS 输入无效");
        std::vector<uint32_t> letters;
        letters.reserve(word.size() + 2);
        letters.push_back(0);
        for (char16_t c : word) {
            if (c >= u'A' && c <= u'Z') c = char16_t(c + 32);
            auto it = alphabet_.find(c);
            require(it != alphabet_.end() && it->second != 0, "LTS 字符未映射");
            letters.push_back(it->second);
        }
        letters.push_back(0);

        const auto predict = [&](const std::vector<uint16_t>& gen, size_t at) -> std::pair<const Tree*, uint16_t> {
            const Tree& tree = trees_[letters[at]];
            size_t node = 0;
            while (true) {
                const uint16_t jump = tree.nodes.u16(node * 4) & 0x3fffu;
                const uint16_t val = tree.nodes.u16(node * 4 + 2);
                if (!jump) return {&tree, val};
                size_t q = val;
                bool yes = false;
                bool decided = false;
                while (!decided) {
                    const uint16_t code = tree.questions.u16(q * 2);
                    const uint16_t desc = conditions_.u16(size_t(code & 1023u) * 2);
                    const bool isOut = (desc & 0x4000u) != 0;
                    const uint32_t dist = (desc >> 9) & 15u;
                    const int dir = (desc & 0x2000u) ? 1 : -1;
                    auto symAt = [&](int64_t off) -> uint32_t {
                        if (isOut) {
                            if (off == int64_t(at)) return 1;
                            return (off >= 1 && size_t(off - 1) < gen.size()) ? gen[size_t(off - 1)] : 0u;
                        }
                        return (off >= 0 && size_t(off) < letters.size()) ? letters[size_t(off)] : 0u;
                    };
                    int64_t idx = int64_t(at);
                    for (uint32_t step = 0; step < dist && symAt(idx); ++step) idx += dir;
                    const uint32_t sym = symAt(idx);
                    const auto& set = sets_[isOut ? 1 : 0];
                    const uint32_t member = (set.data.u32((size_t(desc & 511u) * set.width + (sym >> 5)) * 4) >> (sym & 31u)) & 1u;
                    const uint32_t op = code >> 13;
                    const uint32_t skip = (code >> 10) & 7u;
                    // 0=next, 1=skip, 2=true, 3=false
                    static constexpr uint8_t kTrueAct[7]  = {1, 1, 1, 2, 3, 2, 3};
                    static constexpr uint8_t kFalseAct[7] = {0, 2, 3, 1, 1, 3, 2};
                    const uint8_t act = member ? kTrueAct[op] : kFalseAct[op];
                    if (act == 2) { yes = true; decided = true; }
                    else if (act == 3) { yes = false; decided = true; }
                    else q += skip + (act == 0 ? 1 : 0);
                }
                node += jump + (yes ? 0 : 1);
            }
        };

        std::vector<Candidate> beam = {{1.0f, {}}};
        for (size_t at = 1; at + 1 < letters.size(); ++at) {
            std::vector<Candidate> next;
            next.reserve(32);
            size_t worst = 0;
            const auto insert = [&](Candidate cand) {
                if (next.size() == 32) {
                    if (cand.prob <= next[worst].prob) return;
                    next[worst] = std::move(cand);
                } else {
                    next.push_back(std::move(cand));
                }
                if (next.size() == 32) {
                    worst = 0;
                    for (size_t i = 1; i < 32; ++i) if (next[i].prob < next[worst].prob) worst = i;
                }
            };
            for (const auto& st : beam) {
                const auto [tree, val] = predict(st.gen, at);
                if (val < 1024) {
                    auto g = st.gen; g.push_back(val);
                    insert({st.prob, std::move(g)});
                    continue;
                }
                const size_t start = size_t(val - 1024) * 4;
                const uint16_t cnt = tree->distributions.u16(start) & 63u;
                uint32_t total = 0;
                for (uint16_t i = 0; i < cnt; ++i) total += tree->distributions.u16(start + size_t(i) * 4 + 2);
                const float scale = 1.0f / float(total);
                for (uint16_t i = 0; i < cnt; ++i) {
                    const uint16_t w = tree->distributions.u16(start + size_t(i) * 4 + 2);
                    const uint16_t lbl = tree->distributions.u16(start + size_t(i) * 4) >> 6;
                    auto g = st.gen; g.push_back(lbl);
                    insert({(float(w) * st.prob) * scale, std::move(g)});
                }
            }
            beam.swap(next);
        }
        float total = 0.0f;
        for (const auto& st : beam) total += st.prob;
        const float scale = total ? (1.0f / total) : 100.0f;
        for (auto& st : beam) st.prob *= scale;
        sortCandidates(beam);
        if (beam.size() > 10) {
            float sum = 0.0f;
            for (size_t i = 0; i < 10; ++i) sum += beam[i].prob;
            const float inv = 1.0f / sum;
            for (size_t i = 0; i < 10; ++i) beam[i].prob *= inv;
        }
        require(!beam.empty() && beam[0].prob >= 0.005f, "LTS 无有效候选");

        std::string raw;
        for (uint16_t id : beam[0].gen) { raw.append(labels_[id]); raw.push_back(' '); }
        std::string cleaned;
        for (size_t i = 0; i < raw.size(); ++i) {
            if (raw[i] == '#' && i + 1 < raw.size()) { ++i; continue; }
            cleaned.push_back(raw[i] == '&' ? ' ' : raw[i]);
        }
        if (!cleaned.empty()) cleaned.pop_back();
        std::vector<std::string> tokens;
        std::istringstream iss(cleaned);
        std::string tok;
        while (iss >> tok) tokens.push_back(std::move(tok));
        require(!tokens.empty(), "LTS 输出为空");
        return tokens;
    }
};

// 原 CSyllableSeg 音节化（EnUS）
class NativeSyllables {
    std::unordered_map<std::string, uint16_t> byName_;
    std::unordered_map<uint16_t, uint32_t> flags_;
    std::unordered_set<uint64_t> prefixes_;
    uint16_t delimiter_ = 0;

    static uint64_t packPrefix(const uint16_t* data, size_t len) {
        uint64_t v = uint64_t(len) << 48;
        for (size_t i = 0; i < len; ++i) v |= uint64_t(data[i]) << (i * 12);
        return v;
    }
    static std::string toUpperAscii(const std::u16string& s) {
        std::string out(s.size(), '\0');
        for (size_t i = 0; i < s.size(); ++i) {
            char c = char(s[i] & 0xff);
            if (c >= 'a' && c <= 'z') c = char(c - 32);
            out[i] = c;
        }
        return out;
    }

public:
    NativeSyllables() = default;

    static NativeSyllables loadEn(const LanguageResources& enContainer) {
        const auto bytes = enContainer.find("0d77f6784862384b9d11c099efd046b1", "390db47a268f0544968c2a84ea60879a", 65536);
        const auto defs = enContainer.find("4b58a5296f5a4d4dbc817b524468fe8c", "641b3f15ac812e4c8eab132a1aef81c3", 65536);
        require(bool(bytes) && bool(defs), "缺少英文音节化资源");
        NativeSyllables s;
        const auto names = parseNativePhoneDefinitions(defs);
        for (const auto& [id, nm] : names) s.byName_[toUpperAscii(nm)] = id;
        for (size_t i = 0; i < names.size(); ++i) s.flags_[defs.u16(8 + i * 52)] = defs.u32(8 + i * 52 + 48);
        s.delimiter_ = s.byName_.at("-");
        const uint32_t cnt = bytes.u32(0);
        for (uint32_t row = 0; row < cnt; ++row) {
            uint16_t pref[4]{};
            size_t len = 0;
            for (size_t col = 0; col < 4; ++col) {
                const uint16_t code = bytes.u16(4 + size_t(row) * 8 + col * 2);
                if (!code) break;
                pref[len++] = code;
                s.prefixes_.insert(packPrefix(pref, len));
            }
        }
        return s;
    }

    std::vector<uint16_t> encodeIds(const std::vector<std::string>& tokens) const {
        std::vector<uint16_t> ids;
        for (const auto& raw : tokens) {
            std::string key = raw;
            for (char& c : key) if (c >= 'a' && c <= 'z') c = char(c - 32);
            auto it = byName_.find(key);
            if (it != byName_.end()) { ids.push_back(it->second); continue; }
            require(key.size() >= 2 && (key.back() == '1' || key.back() == '2'), "音节化音素未映射");
            std::string base = key.substr(0, key.size() - 1);
            std::string st(1, key.back());
            ids.push_back(byName_.at(base));
            ids.push_back(byName_.at(st));
        }
        return ids;
    }

    std::vector<uint16_t> splitIds(const std::vector<uint16_t>& input) const {
        size_t remaining = 0;
        std::vector<uint16_t> result;
        result.reserve(input.size() + 8);
        for (uint16_t c : input) {
            const uint32_t fl = flags_.at(c);
            if (fl & 1u) ++remaining;
            if (!(fl & 0x40000000u)) result.push_back(c);
        }
        for (int64_t idx = int64_t(result.size()) - 1; idx > 0; --idx) {
            if (!(flags_.at(result[size_t(idx)]) & 1u)) continue;
            int64_t boundary = idx;
            while (boundary > 0 && idx - boundary < 4) {
                const size_t len = size_t(idx - (boundary - 1));
                if (!prefixes_.count(packPrefix(result.data() + size_t(boundary - 1), len))) break;
                --boundary;
            }
            if (boundary > 0 && remaining > 1) result.insert(result.begin() + boundary, delimiter_);
            --remaining;
            idx = boundary;
        }
        return result;
    }

    bool isComplete(const std::vector<uint16_t>& input) const {
        int count = 0, vowels = 0, consonants = 0, special = 0;
        const auto valid = [&]() { return count > 0 && (vowels > 0 ? vowels < 2 : (special > 0 && consonants != 1)); };
        for (uint16_t c : input) {
            const uint32_t fl = flags_.at(c);
            if (fl & 0x40000000u) {
                if (!valid()) return false;
                count = vowels = consonants = special = 0;
                continue;
            }
            ++count;
            if (fl & 1u) ++vowels;
            if (fl & 2u) ++consonants;
            if (fl & 4u) ++special;
        }
        return valid();
    }

    std::vector<uint16_t> completeIds(const std::vector<uint16_t>& input) const {
        return isComplete(input) ? input : splitIds(input);
    }
};

// 原英文拼读表（MSTTSLocEnUS.dat）
class NativeSpellout {
    std::unordered_map<uint32_t, std::vector<uint16_t>> entries_;
    std::unordered_map<uint32_t, uint16_t> flags_;
public:
    NativeSpellout() = default;

    static NativeSpellout load(const LanguageResources& enContainer) {
        const auto bytes = enContainer.find("0af5e4f6b88354478cc9d1f772268bf8", "a3a5b9802aa8204f885e5ca16aa05005", 1024 * 1024);
        require(bool(bytes) && bytes.size >= 20, "缺少英文拼读表资源");
        const uint32_t count = bytes.u32(0);
        const size_t pool = 4 + size_t(count) * 16;
        NativeSpellout out;
        for (uint32_t i = 0; i < count; ++i) {
            const size_t pos = 4 + size_t(i) * 16;
            const uint32_t key = bytes.u32(pos);
            const uint16_t fl = bytes.u16(pos + 4);
            const uint32_t phOff = bytes.u32(pos + 12);
            std::vector<uint16_t> ph;
            for (size_t at = pool + phOff; at + 2 <= bytes.size && bytes.u16(at) != 0; at += 2) ph.push_back(bytes.u16(at));
            out.entries_[key] = std::move(ph);
            out.flags_[key] = fl;
        }
        return out;
    }

    std::vector<uint16_t> lookupLetter(char16_t ch) const {
        auto it = entries_.find(uint32_t(ch));
        require(it != entries_.end() && !it->second.empty(), "拼读表缺少字母");
        return it->second;
    }

    bool shouldSpell(std::u16string_view text) const {
        bool vowel = false, consonant = false;
        for (char16_t ch : text) {
            const uint16_t fl = flags_.at(uint32_t(ch));
            if (fl & 4u) consonant = true;
            else if (fl & 1u) vowel = true;
        }
        return !(vowel && consonant);
    }

    std::vector<uint16_t> convert(std::u16string_view text, uint16_t sep, size_t cap = 384) const {
        std::vector<uint16_t> ids;
        for (char16_t ch : text) {
            if (ch == 0) break;
            auto it = entries_.find(uint32_t(ch));
            if (it == entries_.end() || it->second.empty()) continue;
            if (!ids.empty()) {
                if (ids.size() >= cap - 1) break;
                ids.push_back(sep);
            }
            if (ids.size() + it->second.size() >= cap) break;
            ids.insert(ids.end(), it->second.begin(), it->second.end());
        }
        return ids;
    }
};

// 原 214f70 发音筛选器 + 英文形态/复合词引擎
class EnglishMorphologyAndCompound {
    struct MorphRule {
        uint8_t flags = 0;
        std::u16string phones;
        std::vector<std::pair<uint16_t, uint16_t>> transitions;
    };
    struct Inflections {
        std::unordered_map<uint16_t, uint32_t> flags;
        std::unordered_set<uint16_t> delims, dExcept;
        uint16_t s = 0, z = 0, r = 0, d = 0, t = 0;
        std::u16string eS, eZ, eAxz, eD, eT, eIhd;

        uint16_t last(const std::u16string& ph) const {
            for (int64_t i = int64_t(ph.size()) - 1; i >= 0; --i) {
                const uint16_t c = uint16_t(ph[size_t(i)]);
                if (!(flags.at(c) & 0x70000000u) && !delims.count(c)) return c;
            }
            return 0;
        }
        std::u16string replaceFinalWithS(std::u16string ph) const {
            ph.back() = char16_t(s);
            return ph;
        }
        std::u16string append(const std::u16string& ph, bool isD) const {
            const uint16_t l = last(ph);
            const uint32_t p = l ? flags.at(l) : 0u;
            const std::u16string* suf = nullptr;
            if (!isD) {
                if (l == r) suf = &eZ;
                else if ((p & 0x8000u) || l == s || l == z) suf = &eAxz;
                else if ((p & 0xau) == 2u) suf = &eS;
                else suf = &eZ;
            } else {
                if (l == t || l == d) suf = &eIhd;
                else if ((p & 8u) || dExcept.count(l)) suf = &eD;
                else suf = &eT;
            }
            return ph.size() + suf->size() < 384 ? (ph + *suf) : ph;
        }
    };

    const Lexicon* enLex_ = nullptr;
    const PosDefinitions* enDefs_ = nullptr;
    Inflections infl_;
    std::array<MorphRule, 32> rules_;
    std::u16string axl_, l_, iy_, axler_, ler_;
    uint16_t ampDelim_ = 0;
    // 214f70 selector
    std::u16string selKs_, selYuw_, selYuh_, selYax_;
    // compound scores
    VocabTrie scoreTrie_;
    ResourceSlice scoreData_;
    bool hasScores_ = false;

    static std::string toLowerAscii(std::u16string_view s) {
        std::string out(s.size(), '\0');
        for (size_t i = 0; i < s.size(); ++i) {
            char c = char(s[i] & 0xff);
            if (c >= 'A' && c <= 'Z') c = char(c + 32);
            out[i] = c;
        }
        return out;
    }
    static std::u16string toLowerU16(std::u16string_view s) {
        std::u16string out(s);
        for (char16_t& c : out) if (c >= u'A' && c <= u'Z') c = char16_t(c + 32);
        return out;
    }

    int selectPron(std::u16string_view word, const std::u16string& phones) const {
        std::u16string filtered;
        for (char16_t ch : phones) if (infl_.flags.at(uint16_t(ch)) & 3u) filtered.push_back(ch);
        const std::string folded = toLowerAscii(word);
        int32_t adj = 0;
        const auto runRule = [&](char pat, const std::vector<const std::u16string*>& choices) {
            size_t wp = 0, pp = 0;
            while (wp <= folded.size()) {
                const size_t f = folded.find(pat, wp);
                if (f == std::string::npos) break;
                size_t bestAt = std::u16string::npos, bestLen = 0;
                for (const auto* ch : choices) {
                    const size_t at = filtered.find(*ch, pp);
                    if (at != std::u16string::npos) { bestAt = at; bestLen = ch->size(); break; }
                }
                if (bestAt == std::u16string::npos) break;
                adj += 1;
                wp = f + 1;
                pp = bestAt + bestLen;
            }
        };
        runRule('x', {&selKs_});
        runRule('u', {&selYuw_, &selYuh_, &selYax_});
        int alpha = 0;
        for (char16_t c : word) if ((c >= u'A' && c <= u'Z') || (c >= u'a' && c <= u'z')) ++alpha;
        return double(filtered.size()) < double(alpha) * 1.2475 + double(adj) ? 1 : 0;
    }

    std::optional<double> lookupScore(const std::u16string& lower) const {
        if (!hasScores_ || lower.empty()) return std::nullopt;
        const auto res = scoreTrie_.lookup(lower);
        if (res.index < 0 || res.matched != lower.size()) return std::nullopt;
        double val = 0.0;
        const uint64_t bits = scoreData_.u64(size_t(res.index) * 8);
        std::memcpy(&val, &bits, 8);
        return val;
    }

    struct StemRoot { uint16_t attr; std::u16string phones; };

    std::vector<StemRoot> lookupStem(const std::u16string& lower) const {
        const auto entries = enLex_->pronunciations(lower);
        std::vector<StemRoot> kept;
        for (const auto& e : entries) {
            if (!(e.flags & 0x4000u)) continue;
            std::vector<uint16_t> attrs;
            for (const auto& g : e.groups) {
                uint16_t mx = 0;
                bool any = false;
                for (uint32_t id : g) {
                    if (enDefs_->hasBase(uint16_t(id)) && (!any || id > mx)) { mx = uint16_t(id); any = true; }
                }
                if (any && std::find(attrs.begin(), attrs.end(), mx) == attrs.end()) attrs.push_back(mx);
            }
            for (uint16_t a : attrs) {
                if (selectPron(lower, e.phones) == 1) kept.push_back({a, e.phones});
            }
        }
        return kept;
    }

    static std::pair<int, size_t> findSuffix(std::u16string_view text, size_t len) {
        static constexpr std::pair<std::u16string_view, int> kSuf[] = {
            {u"er",5},{u"est",6},{u"ing",2},{u"able",14},{u"ible",14},{u"ably",24},{u"ibly",24},
            {u"ically",26},{u"ily",28},{u"ly",13},{u"y",11},{u"ment",8},{u"or",7},{u"ness",15},
            {u"less",10},{u"icize",30},{u"ize",17},{u"iz",18},{u"icism",29},{u"icise",31},
            {u"ism",16},{u"ed",1},{u"'s",3},{u"s",0},{u"'",4},{u"age",9},{u"hood",19},
            {u"ful",20},{u"like",21},{u"wise",22},{u"ish",23},{u"ship",25},{u"some",27}
        };
        for (const auto& [s, kind] : kSuf) {
            if (len >= s.size() + 2 && text.substr(len - s.size(), s.size()) == s) return {kind, len - s.size()};
        }
        return {-1, len};
    }

public:
    EnglishMorphologyAndCompound() = default;

    static EnglishMorphologyAndCompound load(const LanguageResources& enContainer,
                                             const Lexicon& enLex,
                                             const PosDefinitions& enDefs) {
        EnglishMorphologyAndCompound m;
        m.enLex_ = &enLex;
        m.enDefs_ = &enDefs;
        const auto defsSlice = enContainer.find("4b58a5296f5a4d4dbc817b524468fe8c", "641b3f15ac812e4c8eab132a1aef81c3", 65536);
        require(bool(defsSlice), "缺少英文音素定义");
        const auto names = parseNativePhoneDefinitions(defsSlice);
        std::unordered_map<std::string, uint16_t> byName;
        for (const auto& [id, nm] : names) {
            std::string up(nm.size(), '\0');
            for (size_t i = 0; i < nm.size(); ++i) {
                char c = char(nm[i] & 0xff);
                if (c >= 'a' && c <= 'z') c = char(c - 32);
                up[i] = c;
            }
            byName[up] = id;
        }
        for (size_t i = 0; i < names.size(); ++i) m.infl_.flags[defsSlice.u16(8 + i * 52)] = defsSlice.u32(8 + i * 52 + 48);
        const auto idOf = [&](const std::string& n) { return byName.at(n); };
        const auto enc = [&](const std::string& seq) {
            std::u16string out;
            std::istringstream iss(seq);
            std::string tok;
            while (iss >> tok) out.push_back(char16_t(idOf(tok)));
            return out;
        };
        m.ampDelim_ = idOf("&");
        m.infl_.delims = {idOf("-"), idOf("&"), idOf("-SIL-")};
        m.infl_.s = idOf("S"); m.infl_.z = idOf("Z"); m.infl_.r = idOf("R");
        m.infl_.d = idOf("D"); m.infl_.t = idOf("T");
        m.infl_.dExcept = {idOf("Z"), idOf("R"), idOf("V"), idOf("W"), idOf("DH"), idOf("JH")};
        m.infl_.eS = enc("S"); m.infl_.eZ = enc("Z"); m.infl_.eAxz = enc("AX Z");
        m.infl_.eD = enc("D"); m.infl_.eT = enc("T"); m.infl_.eIhd = enc("IH D");
        m.axl_ = enc("AX L"); m.l_ = enc("L"); m.iy_ = enc("IY");
        m.axler_ = enc("AX L ER"); m.ler_ = enc("L ER");
        m.selKs_ = enc("K S"); m.selYuw_ = enc("Y UW"); m.selYuh_ = enc("Y UH"); m.selYax_ = enc("Y AX");

        const auto posId = [&](const char* nm) -> uint16_t {
            auto opt = enDefs.findAttributeByName(nm);
            require(opt.has_value(), "词形规则缺少英文词性名");
            return *opt;
        };
        const uint16_t pVerb = posId("verb"), pNoun = posId("noun"), pAdj = posId("adj"),
                       pAdv = posId("adv"), pPastP = posId("verbpastp"), pIng = posId("verbing");
        struct RawR { const char* seq; uint8_t fl; std::vector<std::pair<uint16_t, uint16_t>> tr; };
        const std::array<RawR, 32> raw = {{
            {"S",0,{{pVerb,pVerb},{pNoun,pNoun}}},
            {"D",7,{{pVerb,pVerb},{pVerb,pAdj},{pVerb,pPastP}}},
            {"IH NG",5,{{pVerb,pIng},{pVerb,pAdj},{pVerb,pNoun}}},
            {"S",0,{{pNoun,pNoun}}},
            {"",0,{{pNoun,pNoun}}},
            {"ER",7,{{pVerb,pNoun},{pAdj,pAdj},{pAdv,pAdv},{pAdj,pAdv}}},
            {"AX S T",7,{{pAdj,pAdj},{pAdv,pAdv},{pAdj,pAdv}}},
            {"ER",5,{{pVerb,pNoun}}},
            {"M AX N T",2,{{pVerb,pNoun}}},
            {"IH JH",5,{{pVerb,pNoun}}},
            {"L IH S",2,{{pNoun,pAdj}}},
            {"IY",5,{{pNoun,pAdj},{pAdj,pAdv}}},
            {"AX D L IY",7,{{pVerb,pAdj},{pVerb,pAdv}}},
            {"L IY",16,{{pNoun,pAdj},{pAdj,pAdv}}},
            {"AX - B AX L",7,{{pVerb,pAdj},{pNoun,pAdj}}},
            {"N IH S",2,{{pAdj,pNoun}}},
            {"IH Z AX M",1,{{pAdj,pNoun},{pNoun,pNoun}}},
            {"AY Z",1,{{pNoun,pVerb},{pAdj,pVerb}}},
            {"AY Z",1,{{pNoun,pVerb},{pAdj,pVerb}}},
            {"H UH D",0,{{pNoun,pNoun}}},
            {"F AX L",0,{{pNoun,pAdj},{pVerb,pAdj}}},
            {"L AY K",0,{{pNoun,pAdj}}},
            {"W AY Z",2,{{pNoun,pAdj}}},
            {"IH SH",5,{{pNoun,pAdj}}},
            {"AX - B L IY",7,{{pVerb,pAdv},{pNoun,pAdv}}},
            {"SH IH 2 P",0,{{pNoun,pNoun}}},
            {"L IY",0,{{pAdj,pAdv}}},
            {"S AX M",2,{{pNoun,pAdj}}},
            {"AX L IY",12,{{pNoun,pAdv}}},
            {"IH Z AX M",1,{{pAdj,pNoun},{pNoun,pNoun}}},
            {"AY Z",1,{{pNoun,pVerb},{pAdj,pVerb}}},
            {"AY Z",1,{{pNoun,pVerb},{pAdj,pVerb}}}
        }};
        for (size_t i = 0; i < 32; ++i) m.rules_[i] = {raw[i].fl, enc(raw[i].seq), raw[i].tr};

        const auto scBytes = enContainer.find("d92470fb658580479da1da52186ac12c", "890f1a8b76fdb04db7d1dcd49dff6ce6", 16 * 1024 * 1024);
        if (scBytes && scBytes.size >= 64) {
            const uint32_t trieStart = scBytes.u32(0), trieBytes = scBytes.u32(4), scoreStart = scBytes.u32(8), cnt = scBytes.u32(12);
            m.scoreTrie_ = VocabTrie::parse(scBytes.sub(trieStart, trieBytes));
            m.scoreData_ = scBytes.sub(scoreStart, size_t(cnt) * 8);
            m.hasScores_ = true;
        }
        return m;
    }

    // 词形推导（返回首候选音素）
    std::optional<std::u16string> deriveMorphology(std::u16string_view rawWord) const {
        const std::u16string word = toLowerU16(rawWord);
        size_t length = word.size();
        std::vector<int> kinds;
        std::vector<StemRoot> roots;
        const auto query = [&](const std::u16string& text, std::function<std::u16string(std::u16string)> tf = nullptr) {
            for (char16_t c : text) if (c < u'a' || c > u'z') return false;
            auto kept = lookupStem(text);
            if (kept.empty()) return false;
            if (tf) for (auto& r : kept) r.phones = tf(std::move(r.phones));
            roots = std::move(kept);
            return true;
        };
        const auto endsWith = [](const std::u16string& a, const std::u16string& b) {
            return a.size() >= b.size() && a.compare(a.size() - b.size(), b.size(), b) == 0;
        };
        const auto appendE = [&]() {
            return query(word.substr(0, length) + u"e", [&](std::u16string ph) {
                return (word[length - 1] == u'l' && endsWith(ph, axl_)) ? (ph.substr(0, ph.size() - 2) + l_) : ph;
            });
        };
        const auto appendY = [&]() {
            return query(word.substr(0, length) + u"y", [&](std::u16string ph) {
                return endsWith(ph, iy_) ? ph.substr(0, ph.size() - 1) : ph;
            });
        };
        const auto appendL = [&]() {
            return query(word.substr(0, length) + u"l", [&](std::u16string ph) {
                return endsWith(ph, l_) ? ph.substr(0, ph.size() - 1) : ph;
            });
        };
        const auto ordinary = [&](int kind) -> bool {
            const char16_t last = word[length - 1];
            const uint8_t fl = rules_[size_t(kind)].flags;
            if ((fl & 1u) && last != u'o' && last != u'w' && last != u'y' && (last != u'e' || kind == 1)) {
                if (appendE()) return true;
            }
            if (kind == 11 && last == u'y') { kinds.erase(kinds.begin()); return false; }
            if (query(word.substr(0, length))) return true;
            if ((fl & 2u) && last == u'i' && query(word.substr(0, length - 1) + u"y")) return true;
            static constexpr std::u16string_view kBlocked = u"oaefhiksuwyz";
            if ((fl & 4u) && length >= 2 && kBlocked.find(last) == std::u16string_view::npos &&
                last == word[length - 2] && query(word.substr(0, length - 1))) return true;
            if ((fl & 16u) && appendL()) return true;
            return false;
        };

        bool found = false;
        for (int step = 0; step < 64 && kinds.size() < 16; ++step) {
            auto [kind, nextLen] = findSuffix(word, length);
            length = nextLen;
            if (kind < 0) break;
            kinds.insert(kinds.begin(), kind);
            if (kind == 0) {
                if (word[length - 1] == u's') { kinds.erase(kinds.begin()); break; }
                found = query(word.substr(0, length));
                if (!found && word[length - 1] == u'e') {
                    if (length >= 2 && word.substr(length - 2, 2) == u"ie") found = query(word.substr(0, length - 2) + u"y");
                    if (!found) found = query(word.substr(0, length - 1));
                }
            } else if (kind == 24) {
                found = query(word.substr(0, length + 3) + u"e", [&](std::u16string ph) {
                    return (ph.size() > 2 && endsWith(ph, axl_)) ? (ph.substr(0, ph.size() - 2) + l_) : ph;
                });
                if (found) kinds[0] = 11;
                else found = ordinary(24);
            } else if (kind == 28) {
                found = appendY();
            } else if (kind == 26 || kind == 29 || kind == 30 || kind == 31) {
                found = query(word.substr(0, length + 2), kind == 26 ? std::function<std::u16string(std::u16string)>(nullptr)
                    : [&](std::u16string ph) { return infl_.replaceFinalWithS(std::move(ph)); });
                if (!found) length += 2;
            } else {
                found = ordinary(kind);
            }
            if (found) break;
        }
        if (!found || roots.empty()) return std::nullopt;

        // 应用词形规则链
        std::vector<StemRoot> outputs;
        std::unordered_set<uint16_t> seen;
        for (const auto& root : roots) {
            std::vector<uint16_t> attrs = {root.attr};
            std::u16string ph = root.phones;
            for (int k : kinds) {
                const auto& r = rules_[size_t(k)];
                std::vector<uint16_t> next;
                for (uint16_t a : attrs) {
                    for (const auto& [fr, to] : r.transitions) {
                        if (fr == a && std::find(next.begin(), next.end(), to) == next.end()) next.push_back(to);
                    }
                }
                if (next.empty()) { attrs.clear(); break; }
                attrs = std::move(next);
                if (k == 0 || k == 1 || k == 3) ph = infl_.append(ph, k == 1);
                else if (k == 29 || k == 30) ph = infl_.replaceFinalWithS(ph) + r.phones;
                else ph += r.phones;
            }
            for (uint16_t a : attrs) {
                if (seen.insert(a).second && outputs.size() < 5) outputs.push_back({a, ph});
            }
        }
        std::u16string firstPh;
        if (!outputs.empty()) {
            firstPh = outputs[0].phones;
        } else {
            firstPh = roots[0].phones;
            for (int k : kinds) firstPh += rules_[size_t(k)].phones;
        }
        if (word.size() > 4 && endsWith(firstPh, axler_)) {
            const size_t idx = word.size() - (word[word.size() - 4] == u'l' ? 5 : 4);
            if (word[idx] != u'a' && word[idx] != u'e') {
                firstPh = firstPh.substr(0, firstPh.size() - axler_.size()) + ler_;
            }
        }
        return firstPh;
    }

    // 原模式 1 片段发音（EnUS 词典首候选 -> 词形推导）
    std::optional<std::u16string> pronounceFragment(const std::u16string& word) const {
        const auto cands = enLex_->pronunciations(word);
        if (!cands.empty()) return cands[0].phones;
        return deriveMorphology(word);
    }

    // 原 21a9a0 / 21c340 复合词切分与发音
    std::optional<std::vector<uint16_t>> tryCompound(const std::u16string& text) const {
        if (text.size() < 6 || text.size() > 32) return std::nullopt;
        bool allUpper = true, capLower = true;
        for (size_t i = 0; i < text.size(); ++i) {
            const char16_t c = text[i];
            const bool isUp = (c >= u'A' && c <= u'Z'), isLo = (c >= u'a' && c <= u'z');
            if (!isUp && !isLo) return std::nullopt;
            if (!isUp) allUpper = false;
            if (i > 0 && !isLo) capLower = false;
        }
        if (!allUpper && !capLower) return std::nullopt;

        const auto lookupExists = [&](const std::u16string& w) -> bool {
            const std::u16string lo = toLowerU16(w);
            if (enLex_->lookup(lo).has_value()) return true;
            return deriveMorphology(lo).has_value();
        };

        struct Side { size_t start = 0, len = 0; std::array<int, 3> before{0, 0, 0}; double score = 0.0; };
        struct Rec { Side left, right; };
        std::vector<Rec> recs(text.size());
        for (size_t i = 0; i < text.size(); ++i) {
            recs[i].left = {0, text.size() - i - 1, {0, 0, 0}, 0.0};
            recs[i].right = {text.size() - i - 1, i + 1, {0, 0, 0}, 0.0};
        }
        const auto ask = [&](Side& side, int mode) -> bool {
            const std::u16string w = text.substr(side.start, side.len);
            if (side.before[2] == 0) {
                side.before[2] = w.empty() ? 2 : 1;
                if (!w.empty() && w.size() <= 16 && lookupExists(w)) side.before[2] = 2;
            }
            bool ok = (side.before[2] == 2) || (side.before[2] == 3 && mode != 0 && side.before[mode == 1 ? 0 : 1] != 0);
            if (ok && hasScores_) {
                const auto sc = lookupScore(toLowerU16(w));
                ok = sc.has_value() && *sc < 0.97;
                if (ok) side.score = *sc;
            }
            return ok;
        };

        std::vector<std::u16string> parts, pending;
        int64_t low = 0, high = int64_t(text.size()) - 1;
        int longParts = 0;
        bool done = false;
        const auto emit = [&](const Side& s, bool postponed = false) {
            if (!s.len) return;
            const auto w = text.substr(s.start, s.len);
            if (postponed) pending.insert(pending.begin(), w);
            else parts.push_back(w);
            if (s.len >= 3) ++longParts;
        };
        for (int step = 0; !done && step < 256; ++step) {
            auto& whole = recs[size_t(high)];
            if (whole.left.len == 0 && (ask(whole.right, 0) || ask(whole.right, 2))) {
                emit(whole.right); done = true; continue;
            }
            // selectNativeCompoundSplit
            double bestProd = 1000.0;
            int64_t chosen = -1;
            const auto both = [&](int64_t idx) { return ask(recs[size_t(idx)].left, 2) && ask(recs[size_t(idx)].right, 2); };
            for (int64_t idx = high - 3; idx >= low + 2; --idx) {
                if (idx == high || idx == low - 1 || !both(idx)) continue;
                const double prod = recs[size_t(idx)].left.score * recs[size_t(idx)].right.score;
                if (prod < bestProd) { bestProd = prod; chosen = idx; }
            }
            if (chosen < 0) {
                for (int64_t idx = high - 1; idx > high - 3 && idx >= low; --idx) { if (both(idx)) { chosen = idx; break; } }
            }
            if (chosen < 0) {
                for (int64_t idx = std::min(low + 1, high - 4); idx >= low; --idx) { if (both(idx)) { chosen = idx; break; } }
            }
            if (chosen >= 0) {
                low = high = chosen;
                emit(recs[size_t(low)].left);
                emit(recs[size_t(low)].right);
                done = true; continue;
            }
            bool peeled = false;
            for (int64_t idx = high - 1; idx >= low; --idx) {
                if (!recs[size_t(idx)].right.len || !ask(recs[size_t(idx)].right, 1)) continue;
                const Side p = recs[size_t(idx)].right;
                low = idx + 1;
                for (int64_t n = low; n <= high; ++n) { recs[size_t(n)].right.len -= p.len; recs[size_t(n)].right.before = {0, 0, 0}; }
                emit(p, true); peeled = true; break;
            }
            if (!peeled) {
                for (int64_t idx = low; idx < high; ++idx) {
                    if (!ask(recs[size_t(idx)].left, 2)) continue;
                    const Side p = recs[size_t(idx)].left;
                    high = idx;
                    for (int64_t n = low; n <= high; ++n) {
                        recs[size_t(n)].left.len -= p.len;
                        recs[size_t(n)].left.start += p.len;
                        recs[size_t(n)].left.before = {0, 0, 0};
                    }
                    emit(p, false); peeled = true; break;
                }
            }
            if (!peeled) {
                Side rem = recs[size_t(low)].left;
                rem.len += recs[size_t(low)].right.len;
                emit(rem, true); done = true; continue;
            }
            if (longParts > 2) {
                Side rem = recs[size_t(low)].left;
                rem.len += recs[size_t(low)].right.len;
                emit(rem, false); done = true;
            }
        }
        parts.insert(parts.end(), pending.begin(), pending.end());
        for (size_t i = 0; i + 1 < parts.size();) {
            if (parts[i].size() >= 3 && parts[i + 1].size() >= 3) { ++i; continue; }
            parts[i] += parts[i + 1];
            parts.erase(parts.begin() + ptrdiff_t(i + 1));
        }
        if (parts.size() != 2) return std::nullopt;
        for (const auto& p : parts) {
            if (p.size() < 3 || p.size() > 16 || !lookupExists(p)) return std::nullopt;
            if (hasScores_) {
                const auto sc = lookupScore(toLowerU16(p));
                if (!sc.has_value() || *sc > 0.97) return std::nullopt;
            }
        }
        std::vector<uint16_t> combined;
        for (const auto& p : parts) {
            const auto phOpt = pronounceFragment(p);
            const std::u16string ph = phOpt.value_or(std::u16string{});
            if (!selectPron(p, ph) || !phOpt.has_value() || ph.empty()) return std::nullopt;
            size_t cnt = 0;
            for (char16_t ch : ph) if (!(infl_.flags.at(uint16_t(ch)) & 0x70000000u)) ++cnt;
            if (cnt > p.size() + 3) return std::nullopt;
            if (!combined.empty()) combined.push_back(ampDelim_);
            for (char16_t ch : ph) combined.push_back(uint16_t(ch));
        }
        return combined;
    }
};

// 完整英文/混语单词编码器（复刻 native_english_word_encoder.mjs + native_case_pronouncer.mjs）
class EnglishWordEncoder {
    const Lexicon* enLex_ = nullptr;
    const PosDefinitions* enDefs_ = nullptr;
    const PosDefinitions* zhDefs_ = nullptr;
    const PosRules* zhRules_ = nullptr;
    const CrossPosMapping* crossPos_ = nullptr;
    const PhoneConverter* enConv_ = nullptr;
    const AcousticPhoneTable* phoneTable_ = nullptr;
    BackendPhoneMapping backendMap_;
    MixlingualLexicon mixLex_;
    NativeLts lts_;
    NativeSyllables syllables_;
    NativeSpellout spellout_;
    TnNetwork caseNet_;
    EnglishMorphologyAndCompound morph_;
    uint16_t enDash_ = 0, enAmp_ = 0;

    static std::string u16Ascii(const std::u16string& s) {
        std::string out(s.size(), '\0');
        for (size_t i = 0; i < s.size(); ++i) out[i] = char(s[i] & 0xff);
        return out;
    }

    std::vector<uint16_t> ltsSource(std::u16string_view word) const {
        const auto toks = lts_.pronounceTokens(word);
        return syllables_.splitIds(syllables_.encodeIds(toks));
    }

    std::optional<std::vector<uint16_t>> tryCasePronounce(std::u16string_view word) const {
        TnRecognizeOptions opt{};
        opt.mode = 0;
        opt.scope = std::nullopt;
        opt.ruleMask = 1;
        opt.keepForest = true;
        const auto rec = recognizeTnPrefix(caseNet_, word, opt);
        if (!rec.matched || rec.consumed != word.size()) return std::nullopt;
        const std::u16string out = selectTnText(renderTnForest(caseNet_, word, buildTnForest(rec, true)));
        if (out.empty()) return std::nullopt;
        std::vector<uint16_t> result;
        size_t i = 0;
        while (i < out.size()) {
            while (i < out.size() && out[i] == u' ') ++i;
            size_t j = i;
            while (j < out.size() && out[j] != u' ') ++j;
            if (j == i) break;
            const std::u16string_view tok = std::u16string_view(out).substr(i, j - i);
            i = j;
            std::vector<uint16_t> frag;
            if (tok.size() == 7 && tok.substr(1) == u"/SPELL") {
                frag = spellout_.lookupLetter(tok[0]);
            } else if (tok.size() > 16 && tok[0] == u'[' && tok.substr(tok.size() - 15) == u"]/PRONUNCIATION") {
                std::u16string inner(tok.substr(1, tok.size() - 16));
                for (char16_t& c : inner) if (c == u'+') c = u' ';
                const auto conv = enConv_->convert(inner, 384);
                require(conv.status == 0 && !conv.truncated, "大小写注解音素转换失败");
                frag = conv.ids;
            } else if (tok.size() == 1 && ((tok[0] >= u'A' && tok[0] <= u'Z') || (tok[0] >= u'a' && tok[0] <= u'z'))) {
                frag = spellout_.lookupLetter(tok[0]);
            } else {
                const auto phOpt = morph_.pronounceFragment(std::u16string(tok));
                if (phOpt.has_value() && !phOpt->empty()) {
                    for (char16_t ch : *phOpt) frag.push_back(uint16_t(ch));
                } else {
                    frag = syllables_.encodeIds(lts_.pronounceTokens(tok));
                }
            }
            if (!result.empty()) result.push_back(enDash_);
            result.insert(result.end(), frag.begin(), frag.end());
        }
        if (result.empty()) return std::nullopt;
        return syllables_.completeIds(result);
    }

public:
    EnglishWordEncoder(const std::string& modelDir,
                       const LanguageResources& zhContainer,
                       const LanguageResources& enContainer,
                       const Lexicon& enLex,
                       const PosDefinitions& enDefs,
                       const PosDefinitions& zhDefs,
                       const PosRules& zhRules,
                       const CrossPosMapping& crossPos,
                       const PhoneConverter& zhConv,
                       const PhoneConverter& enConv,
                       const AcousticPhoneTable& phoneTable)
        : enLex_(&enLex), enDefs_(&enDefs), zhDefs_(&zhDefs), zhRules_(&zhRules),
          crossPos_(&crossPos), enConv_(&enConv), phoneTable_(&phoneTable),
          backendMap_(BackendPhoneMapping::load(zhContainer, zhConv, enConv)),
          mixLex_(MixlingualLexicon::load(modelDir)),
          lts_(NativeLts::load(enContainer)),
          syllables_(NativeSyllables::loadEn(enContainer)),
          spellout_(NativeSpellout::load(enContainer)),
          morph_(EnglishMorphologyAndCompound::load(enContainer, enLex, enDefs)) {
        const auto caseSlice = enContainer.find("9a56a6191fbf8d4ea13ef2daf57dd66b", "01078deafdb34642983625c15b96230d", 1024 * 1024);
        require(bool(caseSlice), "缺少英文大小写网络资源");
        caseNet_ = TnNetwork::parse(caseSlice, true, 0);
        enDash_ = *enConv.lookup(u"-");
        enAmp_ = *enConv.lookup(u"&");
    }

    bool hasEnLexiconEntry(const std::u16string& word) const {
        return !enLex_->pronunciations(word).empty();
    }

    // 返回声学音素 ID 序列（不含 -bos-/br0/br4/~ 边界）
    std::vector<uint16_t> encodeWordPhones(const std::u16string& word, std::optional<uint16_t> zhTag = std::nullopt) const {
        // 1. 混语词典优先
        if (const auto mixed = mixLex_.lookup(word); mixed.has_value()) {
            struct Tok { std::string name; bool stressed = false; };
            std::vector<Tok> toks;
            for (uint16_t bid : *mixed) {
                auto nmOpt = backendMap_.resolveBackendName(bid);
                require(nmOpt.has_value(), "混语后端音素未映射");
                std::string nm = *nmOpt;
                if (nm == "&") nm = "-";
                if (nm == "1" || nm == "2") {
                    require(!toks.empty(), "混语重音位置无效");
                    toks.back().name.push_back(nm[0]);
                    toks.back().stressed = true;
                } else {
                    toks.push_back({std::move(nm), false});
                }
            }
            std::vector<uint16_t> voice;
            for (const auto& t : toks) {
                auto idOpt = phoneTable_->find(t.name);
                if (!idOpt.has_value() && t.stressed) continue;
                require(idOpt.has_value(), "混语音素不在声学表");
                voice.push_back(*idOpt);
            }
            return voice;
        }

        const auto isAsciiAlpha = [](char16_t c) { return (c >= u'A' && c <= u'Z') || (c >= u'a' && c <= u'z'); };
        const auto isAsciiUpper = [](char16_t c) { return c >= u'A' && c <= u'Z'; };
        const auto isAsciiLower = [](char16_t c) { return c >= u'a' && c <= u'z'; };
        bool allUpper = !word.empty(), allLower = !word.empty();
        for (char16_t c : word) {
            if (!isAsciiUpper(c)) allUpper = false;
            if (!isAsciiLower(c)) allLower = false;
        }

        std::vector<uint16_t> sourceIds;
        const bool singleOrPairUpper = (word.size() == 1 && isAsciiAlpha(word[0])) || (word.size() == 2 && allUpper);
        if (singleOrPairUpper) {
            sourceIds = spellout_.convert(word, enAmp_);
        } else {
            const auto cands = enLex_->pronunciations(word);
            if (!cands.empty()) {
                uint16_t tag = zhTag.value_or(zhDefs_->defaultTag());
                if (!zhTag.has_value()) {
                    auto cc = prepareCrossPosCandidates(*enLex_, word, *enDefs_, *zhDefs_, *crossPos_);
                    auto tagged = tagPosTokens({{word, zhDefs_->defaultTag(), 0, std::move(cc.variants), std::move(cc.candidates)}},
                                               *zhDefs_, *zhRules_, true, false, nullptr);
                    tag = tagged[0].tag;
                }
                const auto sel = selectNativePronunciation(cands, tag);
                const std::u16string& ph = sel.has_value() ? *sel : cands[0].phones;
                for (char16_t ch : ph) sourceIds.push_back(uint16_t(ch));
            } else {
                const auto comp = morph_.tryCompound(word);
                if (comp.has_value()) {
                    sourceIds = syllables_.completeIds(*comp);
                } else if (allUpper && word.size() >= 3) {
                    const auto cp = tryCasePronounce(word);
                    if (cp.has_value()) sourceIds = *cp;
                    else if (word.size() <= 4 || spellout_.shouldSpell(word)) sourceIds = spellout_.convert(word, enAmp_);
                    else sourceIds = ltsSource(word);
                } else if (allLower) {
                    sourceIds = ltsSource(word);
                } else {
                    const auto cp = tryCasePronounce(word);
                    sourceIds = cp.has_value() ? *cp : ltsSource(word);
                }
            }
        }

        std::vector<std::string> labels;
        labels.reserve(sourceIds.size());
        for (uint16_t code : sourceIds) {
            const auto* nm = enConv_->nameOf(code);
            require(nm != nullptr, "英文音素编号未定义");
            std::string s = u16Ascii(*nm);
            labels.push_back(s == "&" ? "-" : std::move(s));
        }
        const auto phoneNames = nativeEnglishToAcousticPhones(labels);
        std::vector<uint16_t> out;
        out.reserve(phoneNames.size());
        for (const auto& nm : phoneNames) out.push_back(phoneTable_->requireId(nm));
        return out;
    }

    // 检查词是否存在于混语词典 ZhCN.mixlingual.dat 中
    bool hasMixlingual(const std::u16string& word) const {
        return mixLex_.lookup(word).has_value();
    }

    // 原始英文拼读（供 SSML <say-as interpret-as="characters"> 使用）
    std::vector<uint16_t> encodeSpelloutWord(std::u16string_view word) const {
        const auto sourceIds = spellout_.convert(word, enAmp_);
        std::vector<std::string> labels;
        for (uint16_t code : sourceIds) {
            const auto* nm = enConv_->nameOf(code);
            require(nm != nullptr, "拼读音素编号未定义");
            std::string s = u16Ascii(*nm);
            labels.push_back(s == "&" ? "-" : std::move(s));
        }
        const auto phoneNames = nativeEnglishToAcousticPhones(labels);
        std::vector<uint16_t> out;
        for (const auto& nm : phoneNames) out.push_back(phoneTable_->requireId(nm));
        return out;
    }
};

} // namespace cpp_frontend
