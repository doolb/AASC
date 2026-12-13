#pragma once
// 纯 C++17 原词性定义层级、规则式中文 POS、跨语言词性映射与英文浮点 RNN POS
// 复刻 native_pos_definitions.mjs、native_pos_rules.mjs、native_cross_pos_mapping.mjs、
// native_cross_pos_candidates.mjs、native_rnn_pos.mjs。

#include "lexicon.hpp"
#include "post_wordbreaker.hpp"
#include "tn_network.hpp"
#include <algorithm>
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

// 原 276fb8 指数位近似 exp（精确复刻 Schraudolph 算法，避免临界词性偏移）
inline double nativeRnnExp(double value) {
    const double bounded = value >= -700.0 ? std::min(700.0, value) : -700.0;
    const uint32_t high = static_cast<uint32_t>(static_cast<int32_t>(bounded * 1512775.3951077673 + 1072632447.0));
    const int exp = int(high >> 20) - 1023;
    const double mant = 1.0 + double(high & 0xfffffu) / 1048576.0;
    return std::ldexp(mant, exp);
}

// 完整词性定义树（ZhCN 199 属性 / EnUS 63 属性）
struct PosAttribute {
    uint16_t id = 0;
    uint16_t parent = 65535;
    std::string name;
};

struct PosEntry {
    uint16_t id = 0;
    uint16_t parent = 65535;
    std::string name;
    uint16_t base = 65535;
    bool hasBase = false;
    bool isBase = false;
};

class PosDefinitions {
    uint16_t defaultTag_ = 65535;
    std::vector<PosAttribute> attributes_;
    std::vector<PosEntry> entries_;
    std::unordered_map<uint16_t, size_t> lookup_;

public:
    PosDefinitions() = default;

    static PosDefinitions parse(const ResourceSlice& lexBytes, const ResourceSlice& baseBytes) {
        require(lexBytes && lexBytes.size >= 0xa4 && lexBytes.size <= 32 * 1024 * 1024, "词性词典切片无效");
        const auto magic = resourceGuid("b3884aeedc2938408c6c6aab8ba3724c");
        require(std::memcmp(lexBytes.data, magic.data(), 16) == 0 && lexBytes.u32(0x24) == lexBytes.size,
                "词性词典魔数无效");
        require(baseBytes && baseBytes.size >= 4 && baseBytes.size <= 65536, "基础词性表无效");
        const uint32_t baseCount = baseBytes.u32(0);
        require(baseCount > 0 && baseCount <= 32766 && baseBytes.size == 4 + size_t(baseCount) * 2,
                "基础词性表长度无效");

        const auto seg = [&](size_t field) {
            const uint32_t st = lexBytes.u32(field), sz = lexBytes.u32(field + 4);
            require(st >= 0xa4 && (st % 4) == 0 && size_t(st) + sz <= lexBytes.size, "词性区段越界");
            return lexBytes.sub(st, sz);
        };
        const auto huffman = seg(0x68), records = seg(0x78), stream = seg(0x88);
        require(huffman.size >= 12 && records.size > 0 && (records.size % 10) == 0 &&
                records.size / 10 < 65535 && stream.size > 0 && (stream.size % 4) == 0,
                "词性属性表布局无效");
        const uint32_t leaves = huffman.u32(0), count = huffman.u32(4), root = huffman.u32(8);
        require(leaves > 0 && leaves <= count && count <= 65535 && root < count &&
                12 + size_t(leaves) * 2 + size_t(count) * 4 == huffman.size,
                "词性 Huffman 树无效");
        const size_t tree = 12 + size_t(leaves) * 2;

        const auto decodeName = [&](uint32_t pos) {
            std::string val;
            for (int i = 0; i <= 1024; ++i) {
                uint32_t node = root;
                while (huffman.u16(tree + size_t(node) * 4) != 65535) {
                    require(pos < stream.size * 8, "词性名称位流越界");
                    const uint32_t bit = (stream.u32((pos >> 5) * 4) >> (pos & 31)) & 1u;
                    node = huffman.u16(tree + size_t(node) * 4 + bit * 2);
                    ++pos;
                }
                const uint16_t code = huffman.u16(12 + size_t(node) * 2);
                if (code == 0) return val;
                val.push_back(char(code & 0xff));
            }
            throw std::runtime_error("词性属性名过长");
        };

        PosDefinitions out;
        const size_t attrCount = records.size / 10;
        out.attributes_.reserve(attrCount);
        uint16_t posId = 65535;
        for (size_t i = 0; i < attrCount; ++i) {
            const uint16_t id = records.u16(i * 10);
            const uint16_t parent = records.u16(i * 10 + 4);
            require(id == i && (parent == 65535 || parent < attrCount), "词性属性索引无效");
            std::string name = decodeName(records.u32(i * 10 + 6));
            std::string lo = name;
            for (char& c : lo) if (c >= 'A' && c <= 'Z') c = char(c + 32);
            if (lo == "pos" && posId == 65535) posId = id;
            out.attributes_.push_back({id, parent, std::move(name)});
        }
        require(posId != 65535, "缺少 pos 根属性");

        std::unordered_set<uint16_t> bases;
        for (uint32_t i = 0; i < baseCount; ++i) {
            const uint16_t b = baseBytes.u16(4 + i * 2);
            require(b < attrCount && bases.insert(b).second, "基础词性编号无效");
        }

        for (const auto& attr : out.attributes_) {
            uint16_t cur = attr.id, base = 65535;
            bool isPos = false;
            std::unordered_set<uint16_t> seen;
            while (cur != 65535) {
                require(seen.insert(cur).second, "词性继承存在环");
                if (base == 65535 && bases.count(cur)) base = cur;
                if (out.attributes_[cur].parent == posId) isPos = true;
                cur = out.attributes_[cur].parent;
            }
            if (isPos) {
                const size_t idx = out.entries_.size();
                out.entries_.push_back({attr.id, attr.parent, attr.name, base, base != 65535, bases.count(attr.id) > 0});
                out.lookup_[attr.id] = idx;
                if (attr.name == "unknown" && attr.parent == posId) out.defaultTag_ = attr.id;
            }
        }
        require(out.defaultTag_ != 65535 && out.isBase(out.defaultTag_), "缺少 unknown 基础词性");
        return out;
    }

    static PosDefinitions load(const LanguageResources& container) {
        const auto lex = container.find("461fd77bb1e76445adee81354818a303", "029ca9f9906586459eb4457690c1a3c4", 32 * 1024 * 1024);
        const auto bases = container.find("d1d11ff8ec6f0d4e8893f4b94152d5b0", "b24813ed15faea499914b2633324ee48", 65536);
        require(bool(lex) && bool(bases), "词性定义资源缺失");
        return parse(lex, bases);
    }

    uint16_t defaultTag() const { return defaultTag_; }
    const std::vector<PosAttribute>& attributes() const { return attributes_; }
    const std::vector<PosEntry>& entries() const { return entries_; }

    uint16_t base(uint16_t id) const {
        auto it = lookup_.find(id);
        return it == lookup_.end() ? defaultTag_ : entries_[it->second].base;
    }
    bool hasBase(uint16_t id) const {
        auto it = lookup_.find(id);
        return it != lookup_.end() && entries_[it->second].hasBase;
    }
    bool isBase(uint16_t id) const {
        auto it = lookup_.find(id);
        return it != lookup_.end() && entries_[it->second].base == id;
    }
    std::optional<uint16_t> findAttributeByName(std::string_view name) const {
        for (const auto& a : attributes_) if (a.name == name) return a.id;
        return std::nullopt;
    }
};

// 原 175c54 / 1ef984 同语言词性候选准备
struct PosCandidates {
    std::vector<uint16_t> variants;
    std::vector<uint16_t> candidates;
};

inline PosCandidates preparePosCandidates(const Lexicon& lexicon, const std::u16string& word,
                                          const PosDefinitions& definitions) {
    const auto records = lexicon.lookup(word);
    PosCandidates out;
    if (!records.has_value()) return out;
    std::unordered_set<uint16_t> seenGroups;
    size_t steps = 0;
    for (const auto& rec : *records) {
        if (rec.kind != 3) continue;
        for (char16_t ch : rec.text) {
            const uint16_t group = uint16_t(ch);
            if (!seenGroups.insert(group).second) continue;
            std::optional<uint16_t> selected;
            for (uint32_t id32 : lexicon.attributeGroup(group)) {
                require(++steps <= 200000, "词性候选展开步数超限");
                const uint16_t id = uint16_t(id32);
                if (definitions.hasBase(id) && (!selected.has_value() || id > *selected)) selected = id;
            }
            if (!selected.has_value() || *selected == definitions.defaultTag()) continue;
            if (std::find(out.variants.begin(), out.variants.end(), *selected) != out.variants.end()) continue;
            require(out.variants.size() < 256, "词性变体过多");
            out.variants.push_back(*selected);
            const uint16_t b = definitions.base(*selected);
            if (std::find(out.candidates.begin(), out.candidates.end(), b) == out.candidates.end()) {
                out.candidates.push_back(b);
            }
        }
    }
    return out;
}

// 原 22af5c EnUS -> ZhCN 跨语言词性映射
class CrossPosMapping {
    std::unordered_map<uint16_t, uint16_t> map_;
public:
    CrossPosMapping() = default;

    static CrossPosMapping parse(const ResourceSlice& bytes) {
        const TnNetwork net = TnNetwork::parse(bytes, false, 0);
        uint32_t targetRule = 0xffffffffu;
        for (uint32_t r = 0; r < net.counts()[0]; ++r) {
            const auto info = net.ruleOutput(r);
            if (info.name == u"POSConvertion_EnUS2ZhCN" && info.scope == u"Native") {
                require(targetRule == 0xffffffffu, "跨语言词性规则重复");
                targetRule = r;
            }
        }
        require(targetRule != 0xffffffffu, "缺少 POSConvertion_EnUS2ZhCN 规则");
        // 遍历规则 0 状态的全部字面弧
        CrossPosMapping out;
        std::vector<TnLiteralMatch> matches;
        for (uint16_t code = 0x1001; code <= 0x10ff; ++code) {
            const char16_t ch = char16_t(code);
            net.matchLiterals(targetRule, 0, std::u16string_view(&ch, 1), 0, matches);
            for (const auto& entry : matches) {
                require(entry.consumed == 1 && entry.target == 65535 && entry.cost == 1, "跨语言词性弧无效");
                const uint32_t group = net.outputGroupForArc(targetRule, entry.arc);
                const auto tree = net.outputGroup(group, std::u16string_view(&ch, 1), 0, 1);
                require(tree.type == 0 && tree.text.size() == 1 && tree.text[0] >= 0x1001 && tree.text[0] <= 0x10ff,
                        "跨语言词性输出无效");
                const uint16_t src = uint16_t(tree.text[0] - 0x1000);
                const uint16_t dst = uint16_t(code - 0x1000);
                require(!out.map_.count(src), "跨语言词性源编号重复");
                out.map_[src] = dst;
            }
        }
        require(!out.map_.empty(), "跨语言词性映射为空");
        return out;
    }

    static CrossPosMapping load(const LanguageResources& zhContainer) {
        const auto slice = zhContainer.find("3caa58771fb09e4583793884189aa909", "01078deafdb34642983625c15b96230d", 1024 * 1024);
        require(bool(slice), "缺少跨语言词性映射资源");
        return parse(slice);
    }

    size_t size() const { return map_.size(); }

    std::optional<uint16_t> convert(uint16_t code) const {
        if (code == 0) return std::nullopt;
        auto it = map_.find(code);
        return it == map_.end() ? std::nullopt : std::optional<uint16_t>(it->second);
    }
};

inline PosCandidates prepareCrossPosCandidates(const Lexicon& enLexicon, const std::u16string& word,
                                               const PosDefinitions& enDefs, const PosDefinitions& zhDefs,
                                               const CrossPosMapping& mapping) {
    const auto src = preparePosCandidates(enLexicon, word, enDefs);
    PosCandidates out;
    for (uint16_t v : src.variants) {
        const auto mapped = mapping.convert(v);
        require(mapped.has_value(), "跨语言词性映射缺失");
        if (*mapped == zhDefs.defaultTag()) continue;
        out.variants.push_back(*mapped);
        const uint16_t b = zhDefs.base(*mapped);
        if (std::find(out.candidates.begin(), out.candidates.end(), b) == out.candidates.end()) {
            out.candidates.push_back(b);
        }
    }
    return out;
}

// 原规则式 POS 规则表（词法规则 + 30 类上下文规则）
struct PosRule {
    uint16_t opcode = 0;
    uint16_t from = 0;
    uint16_t to = 0;
    uint16_t arg = 0;
    std::u16string text;
};

struct PosRules {
    std::vector<PosRule> lexical;
    std::vector<PosRule> context;

    static PosRules parse(const ResourceSlice& bytes) {
        require(bytes && bytes.size >= 24 && bytes.size <= 32 * 1024 * 1024, "POS 规则资源无效");
        struct RawRule { uint16_t op, from, to, arg; uint32_t offset; };
        std::array<std::vector<RawRule>, 2> raw;
        size_t offset = 0;
        for (size_t t = 0; t < 2; ++t) {
            while (true) {
                require(offset + 12 <= bytes.size && raw[t].size() <= 10000, "POS 规则表截断");
                bool allZero = true;
                for (size_t k = 0; k < 12; ++k) if (bytes.data[offset + k] != 0) { allZero = false; break; }
                if (allZero) { offset += 12; break; }
                raw[t].push_back({bytes.u16(offset), bytes.u16(offset + 2), bytes.u16(offset + 4),
                                  bytes.u16(offset + 6), bytes.u32(offset + 8)});
                offset += 12;
            }
        }
        const auto decodeTable = [&](const std::vector<RawRule>& src) {
            std::vector<PosRule> dst;
            dst.reserve(src.size());
            for (const auto& r : src) {
                std::u16string text;
                if (r.offset != 0) {
                    require(r.offset >= offset && (r.offset % 2) == 0 && r.offset < bytes.size, "POS 规则文本偏移无效");
                    size_t end = r.offset;
                    while (end + 2 <= bytes.size && bytes.u16(end) != 0) {
                        end += 2;
                        require(end - r.offset <= 2048, "POS 规则文本过长");
                    }
                    require(end + 2 <= bytes.size, "POS 规则文本未终止");
                    text = bytes.utf16(r.offset, end - r.offset);
                }
                dst.push_back({r.op, r.from, r.to, r.arg, std::move(text)});
            }
            return dst;
        };
        return {decodeTable(raw[0]), decodeTable(raw[1])};
    }

    static PosRules load(const LanguageResources& container) {
        const auto slice = container.find("4818b70c46b7a84fb7e24671bcddb483", "e3327082b8788e45b9320a2163f48359", 32 * 1024 * 1024);
        require(bool(slice), "缺少 POS 规则资源");
        return parse(slice);
    }
};

struct PosToken {
    std::u16string word;
    uint16_t tag = 65535;
    uint8_t kind = 0; // 0=待分类, 1=多候选, 2=未知词, 3=固定/唯一候选
    std::vector<uint16_t> variants;
    std::vector<uint16_t> candidates;
};

inline void applyPosLexical(std::vector<PosToken>& tokens, const std::vector<PosRule>& rules) {
    static const std::u16string kStart = u"S-T-A-R-T";
    const auto wordAt = [&](int64_t idx) -> std::u16string_view {
        return (idx >= 0 && idx < int64_t(tokens.size())) ? std::u16string_view(tokens[size_t(idx)].word) : std::u16string_view(kStart);
    };
    for (size_t i = 0; i < tokens.size(); ++i) {
        auto& tok = tokens[i];
        if (tok.kind != 2) continue;
        const int64_t pos = int64_t(i);
        const std::u16string_view w0 = tok.word;
        for (const auto& r : rules) {
            if (r.from != 0 && r.from != tok.tag) continue;
            bool match = false;
            switch (r.opcode) {
                case 0x101: match = true; break;
                case 0x102: match = w0.empty() || r.text.find(w0[0]) != std::u16string::npos; break;
                case 0x105: case 0x106: match = !w0.empty() && w0.find(r.text) != std::u16string_view::npos; break;
                case 0x10f: case 0x111: match = w0.size() >= r.text.size() && w0.substr(0, r.text.size()) == r.text; break;
                case 0x110: case 0x112: match = w0.size() >= r.text.size() && w0.substr(w0.size() - r.text.size()) == r.text; break;
                case 0x113: case 0x115: match = wordAt(pos + 1) == r.text; break;
                case 0x114: case 0x116: match = wordAt(pos - 1) == r.text; break;
                default: throw std::runtime_error("不支持的 POS 词法操作码");
            }
            if (match) tok.tag = r.to;
        }
    }
}

inline void applyPosContext(std::vector<PosToken>& tokens, const std::vector<PosRule>& rules) {
    static const std::u16string kStart = u"S-T-A-R-T";
    const auto tagAt = [&](int64_t idx) -> uint16_t {
        return (idx >= 0 && idx < int64_t(tokens.size())) ? tokens[size_t(idx)].tag : uint16_t(65534);
    };
    const auto wordAt = [&](int64_t idx) -> std::u16string_view {
        return (idx >= 0 && idx < int64_t(tokens.size())) ? std::u16string_view(tokens[size_t(idx)].word) : std::u16string_view(kStart);
    };
    for (const auto& r : rules) {
        const std::u16string_view rt = r.text;
        const uint16_t t0 = rt.empty() ? uint16_t(0) : uint16_t(rt[0]);
        for (size_t i = 0; i < tokens.size(); ++i) {
            auto& tok = tokens[i];
            if (tok.kind == 3 || tok.tag != r.from) continue;
            if (tok.kind != 2 && std::find(tok.candidates.begin(), tok.candidates.end(), r.to) == tok.candidates.end()) continue;
            const int64_t p = int64_t(i);
            bool match = false;
            switch (r.opcode) {
                case 0x201: match = tagAt(p + 1) == r.arg; break;
                case 0x202: match = tagAt(p + 2) == r.arg; break;
                case 0x203: match = tagAt(p + 1) == r.arg || tagAt(p + 2) == r.arg; break;
                case 0x204: match = tagAt(p + 1) == r.arg || tagAt(p + 2) == r.arg || tagAt(p + 3) == r.arg; break;
                case 0x205: match = tagAt(p - 1) == r.arg; break;
                case 0x206: match = tagAt(p - 2) == r.arg; break;
                case 0x207: match = tagAt(p - 1) == r.arg || tagAt(p - 2) == r.arg; break;
                case 0x208: match = tagAt(p - 1) == r.arg || tagAt(p - 2) == r.arg || tagAt(p - 3) == r.arg; break;
                case 0x209: match = wordAt(p) == rt; break;
                case 0x20a: match = wordAt(p + 1) == rt; break;
                case 0x20b: match = wordAt(p + 2) == rt; break;
                case 0x20c: match = wordAt(p + 1) == rt || wordAt(p + 2) == rt; break;
                case 0x20d: match = wordAt(p + 1) == rt || wordAt(p + 2) == rt || wordAt(p + 3) == rt; break;
                case 0x20e: match = wordAt(p - 1) == rt; break;
                case 0x20f: match = wordAt(p - 2) == rt; break;
                case 0x210: match = wordAt(p - 1) == rt || wordAt(p - 2) == rt; break;
                case 0x211: match = wordAt(p - 1) == rt || wordAt(p - 2) == rt || wordAt(p - 3) == rt; break;
                case 0x212: match = tagAt(p - 1) == r.arg && tagAt(p + 1) == t0; break;
                case 0x213: match = tagAt(p - 2) == r.arg && tagAt(p - 1) == t0; break;
                case 0x214: match = tagAt(p + 1) == r.arg && tagAt(p + 2) == t0; break;
                case 0x215: match = wordAt(p - 1) == rt.substr(0, r.arg) && wordAt(p) == rt.substr(r.arg); break;
                case 0x216: match = tagAt(p - 1) == r.arg && wordAt(p) == rt; break;
                case 0x217: match = wordAt(p) == rt.substr(0, r.arg) && wordAt(p + 1) == rt.substr(r.arg); break;
                case 0x218: match = tagAt(p + 1) == r.arg && wordAt(p) == rt; break;
                case 0x219: match = wordAt(p - 2) == rt.substr(0, r.arg) && wordAt(p) == rt.substr(r.arg); break;
                case 0x21a: match = tagAt(p - 2) == r.arg && wordAt(p) == rt; break;
                case 0x21b: match = wordAt(p) == rt.substr(0, r.arg) && wordAt(p + 2) == rt.substr(r.arg); break;
                case 0x21c: match = tagAt(p + 2) == r.arg && wordAt(p) == rt; break;
                case 0x21d: match = wordAt(p - 1) == rt.substr(0, r.arg) && wordAt(p - 2) == rt.substr(r.arg); break;
                case 0x21e: match = wordAt(p + 1) == rt.substr(0, r.arg) && wordAt(p + 2) == rt.substr(r.arg); break;
                default: throw std::runtime_error("不支持的 POS 上下文操作码");
            }
            if (match) tok.tag = r.to;
        }
    }
}

// 共享只读 mmap 浮点 RNN 模型（用于英文 RNN POS 与中文多音字 RNN）
struct RnnPrediction {
    std::u16string label;
    float confidence = 0.0f;
};

class RnnModel {
    struct MatrixView {
        uint32_t columns = 0;
        uint32_t rows = 0;
        uint32_t stride = 0;
        ResourceSlice raw;
        float at(uint32_t r, uint32_t c) const {
            return raw.f32((size_t(r) * stride + c) * 4);
        }
    };
    struct AuxFeature {
        VocabTrie trie;
        ResourceSlice values;
        uint32_t base = 0;
        uint32_t unkId = 0;
        uint32_t lookup(std::u16string_view w) const {
            const auto res = trie.lookup(w);
            if (res.index >= 0 && res.matched == w.size()) {
                return values.u32(size_t(res.index) * 4) + base;
            }
            return unkId;
        }
    };

    uint32_t vocabularyCount_ = 0;
    uint32_t auxiliarySize_ = 0;
    uint32_t hiddenSize_ = 0;
    std::vector<int32_t> featWord_, featCxtWord_, featPSlot_, featAuxO_;
    std::vector<std::u16string> labels_;
    VocabTrie vocabTrie_;
    ResourceSlice vocabIds_;
    uint32_t unkId_ = 0;
    std::array<MatrixView, 5> matrices_;
    std::vector<AuxFeature> auxiliary_;

    uint32_t lookupVocab(std::u16string_view w) const {
        const auto res = vocabTrie_.lookup(w);
        if (res.index >= 0 && res.matched == w.size()) {
            return vocabIds_.u32(size_t(res.index) * 8);
        }
        return unkId_;
    }

public:
    RnnModel() = default;

    static RnnModel parse(const ResourceSlice& bytes, bool polyphonyMode = false) {
        require(bytes && bytes.size >= 128 && bytes.size <= 16 * 1024 * 1024, "原 RNN 模型资源无效");
        size_t pos = 0;
        const auto take = [&](size_t n) -> ResourceSlice {
            require(n <= bytes.size - pos, "RNN 模型截断");
            auto s = bytes.sub(pos, n);
            pos += n;
            return s;
        };
        const auto u32 = [&]() { return take(4).u32(0); };
        const auto i32 = [&]() { return int32_t(take(4).u32(0)); };

        std::array<uint32_t, 5> header{};
        for (size_t i = 0; i < 5; ++i) header[i] = u32();
        require(header[0] >= 3 && header[0] <= 1000000 &&
                (polyphonyMode ? header[1] <= 4096 : header[1] == 0) &&
                header[2] == 0 && header[3] >= 2 && header[3] <= 256 && header[4] == 0,
                "RNN 模型头无效");

        RnnModel m;
        m.vocabularyCount_ = header[0];
        m.auxiliarySize_ = header[1];
        const uint32_t featureCount = u32();
        require(featureCount <= 6, "RNN 特征数超限");
        bool hasSlot = false, hasWord = false;
        for (uint32_t i = 0; i < featureCount; ++i) {
            const uint32_t len = u32();
            require(len > 0 && len <= 16, "RNN 特征名长度无效");
            const auto text = take(len + 1);
            require(text.data[len] == 0, "RNN 特征名未终止");
            std::string name(reinterpret_cast<const char*>(text.data), strnlen(reinterpret_cast<const char*>(text.data), len));
            const uint32_t cnt = u32();
            require(cnt <= 16, "RNN 特征偏移过多");
            std::vector<int32_t> vals(cnt);
            for (uint32_t k = 0; k < cnt; ++k) {
                vals[k] = i32();
                require(vals[k] >= -32 && vals[k] <= 32, "RNN 特征偏移越界");
            }
            if (name == "WORD") { hasWord = !vals.empty(); m.featWord_ = std::move(vals); }
            else if (name == "SLOT") { hasSlot = !vals.empty(); require(vals.size() == 1, "RNN SLOT 特征未覆盖"); }
            else if (name == "CXTWORD") { m.featCxtWord_ = std::move(vals); }
            else if (name == "PSLOT") { m.featPSlot_ = std::move(vals); }
            else if (polyphonyMode && name == "AUXO") { m.featAuxO_ = std::move(vals); }
            else throw std::runtime_error("不支持的 RNN 特征类型");
        }
        require(hasSlot && hasWord, "RNN 缺少必需特征");

        const uint32_t labelCount = u32(), labelBytes = u32();
        require(labelCount == header[3] && labelBytes <= 65536 && (labelBytes % 2) == 0, "RNN 标签表无效");
        const auto labelRecords = take(size_t(labelCount) * 8);
        const auto labelData = take(labelBytes);
        m.labels_.reserve(labelCount);
        for (uint32_t i = 0; i < labelCount; ++i) {
            const uint32_t off = labelRecords.u32(size_t(i) * 8);
            require((off % 2) == 0 && off < labelBytes, "RNN 标签偏移无效");
            size_t end = off;
            while (end + 2 <= labelBytes && labelData.u16(end) != 0) end += 2;
            require(end + 2 <= labelBytes && end - off <= 64, "RNN 标签终止无效");
            m.labels_.push_back(labelData.utf16(off, end - off));
        }

        const uint32_t vocabCnt = u32(), trieSz = u32(), idxBytes = u32(), skipped = u32();
        require(vocabCnt == header[0] && idxBytes == vocabCnt * 8 && skipped == 0, "RNN 词表头无效");
        m.vocabTrie_ = VocabTrie::parse(take(trieSz));
        m.vocabIds_ = take(idxBytes);
        require(m.vocabTrie_.count() == vocabCnt, "RNN 词表计数不匹配");
        const auto unkRes = m.vocabTrie_.lookup(u"<unk>");
        require(unkRes.index >= 0 && unkRes.matched == 5, "RNN 缺少 <unk>");
        m.unkId_ = m.vocabIds_.u32(size_t(unkRes.index) * 8);

        const uint32_t special = u32();
        m.hiddenSize_ = u32();
        require(special == 0 && m.hiddenSize_ > 0 && m.hiddenSize_ <= 512, "RNN 隐层大小无效");

        for (size_t i = 0; i < 5; ++i) {
            const uint32_t cols = u32(), rows = u32(), stride = u32();
            require(stride >= cols && stride <= cols + 3 && (stride % 4) == 0 &&
                    rows <= 512 && uint64_t(rows) * stride <= 4000000, "RNN 矩阵维度无效");
            m.matrices_[i] = {cols, rows, stride, take(size_t(rows) * stride * 4)};
        }

        if (header[1] > 0) {
            const uint32_t auxCount = u32();
            require(auxCount > 0 && auxCount <= 64, "RNN 辅助特征数无效");
            std::vector<uint32_t> bases(auxCount);
            for (uint32_t i = 0; i < auxCount; ++i) bases[i] = u32();
            m.auxiliary_.reserve(auxCount);
            for (uint32_t i = 0; i < auxCount; ++i) {
                const uint32_t nameLen = u32();
                require(nameLen > 0 && nameLen <= 64, "RNN 辅助特征名过长");
                const auto nameBytes = take((size_t(nameLen) + 1) * 2);
                require(nameBytes.u16(size_t(nameLen) * 2) == 0, "RNN 辅助特征名未终止");
                const auto name = nameBytes.utf16(0, size_t(nameLen) * 2);
                const uint32_t kind = u32(), sz = u32(), tBytes = u32(), vBytes = u32(), sk = u32();
                require(name == u"Word.Text" && kind == 2 && sz > 0 && sz <= 65536 &&
                        vBytes == sz * 4 && sk == 0 && bases[i] < header[1], "不支持的 RNN 辅助特征");
                AuxFeature af{};
                af.trie = VocabTrie::parse(take(tBytes));
                af.values = take(vBytes);
                af.base = bases[i];
                const auto uRes = af.trie.lookup(u"<unk>");
                require(uRes.index >= 0 && uRes.matched == 5, "RNN 辅助特征缺少 <unk>");
                af.unkId = af.values.u32(size_t(uRes.index) * 4) + af.base;
                m.auxiliary_.push_back(std::move(af));
            }
        }
        require(pos == bytes.size, "RNN 模型尾部存在多余字节");
        return m;
    }

    static RnnModel loadEnPos(const LanguageResources& enContainer) {
        const auto slice = enContainer.find("23b93532b6c8ed47af978f763924db13", "442785b88897eb49b8082e7334ae7884", 16 * 1024 * 1024);
        require(bool(slice), "缺少英文 RNN POS 资源");
        return parse(slice, false);
    }

    uint32_t hiddenSize() const { return hiddenSize_; }
    uint32_t vocabularyCount() const { return vocabularyCount_; }
    const std::vector<std::u16string>& labels() const { return labels_; }

    std::vector<RnnPrediction> predictDetails(const std::vector<std::u16string>& words) const {
        if (words.empty()) return {};
        require(words.size() <= 4096, "RNN 词序列过长");
        std::vector<std::u16string> framed;
        const bool alreadyFramed = words[0] == u"<s>";
        if (alreadyFramed) {
            framed = words;
        } else {
            framed.reserve(words.size() + 2);
            framed.push_back(u"<s>");
            framed.insert(framed.end(), words.begin(), words.end());
            framed.push_back(u"</s>");
        }
        const size_t n = framed.size();
        std::vector<uint32_t> ids(n);
        for (size_t i = 0; i < n; ++i) ids[i] = lookupVocab(framed[i]);
        std::vector<uint32_t> preds(n, 0);
        std::vector<float> hidden(hiddenSize_, 1.0f), next(hiddenSize_, 0.0f);
        std::vector<float> scores(labels_.size(), 0.0f);
        std::vector<RnnPrediction> out;
        if (n > 2) out.reserve(n - 2);

        const auto clampIdx = [&](int64_t idx) -> size_t {
            if (idx < 0) return 0;
            if (idx >= int64_t(n)) return n - 1;
            return size_t(idx);
        };

        std::vector<std::pair<uint32_t, float>> sparse;
        for (size_t pos = 0; pos < n; ++pos) {
            sparse.clear();
            // WORD 特征按 id 升序累加
            if (!featWord_.empty()) {
                for (int32_t off : featWord_) {
                    const uint32_t id = ids[clampIdx(int64_t(pos) + off)];
                    bool found = false;
                    for (auto& kv : sparse) {
                        if (kv.first == id) { kv.second += 1.0f; found = true; break; }
                    }
                    if (!found) sparse.emplace_back(id, 1.0f);
                }
                std::sort(sparse.begin(), sparse.end(), [](const auto& a, const auto& b) { return a.first < b.first; });
            }
            uint32_t base = featWord_.empty() ? 0u : vocabularyCount_;
            for (int32_t off : featCxtWord_) {
                sparse.emplace_back(base + ids[clampIdx(int64_t(pos) + off)], 1.0f);
                base += vocabularyCount_;
            }
            for (int32_t off : featAuxO_) {
                const auto& w = framed[clampIdx(int64_t(pos) + off)];
                std::vector<uint32_t> auxIds;
                for (const auto& af : auxiliary_) {
                    const uint32_t aid = af.lookup(w);
                    if (std::find(auxIds.begin(), auxIds.end(), aid) == auxIds.end()) auxIds.push_back(aid);
                }
                std::sort(auxIds.begin(), auxIds.end());
                for (uint32_t aid : auxIds) sparse.emplace_back(base + aid, 1.0f);
                base += auxiliarySize_;
            }
            for (int32_t off : featPSlot_) {
                sparse.emplace_back(base + preds[clampIdx(int64_t(pos) + off)], 1.0f);
                base += uint32_t(labels_.size());
            }

            // next = matrices_[1] * hidden + matrices_[0] * sparse
            for (uint32_t r = 0; r < hiddenSize_; ++r) {
                float recSum = 0.0f;
                for (uint32_t c = 0; c < hiddenSize_; ++c) {
                    recSum = recSum + (matrices_[1].at(r, c) * hidden[c]);
                }
                float spSum = 0.0f;
                for (const auto& [id, val] : sparse) {
                    spSum = spSum + (matrices_[0].at(r, id) * val);
                }
                const float pre = std::max(-50.0f, std::min(50.0f, recSum + spSum));
                next[r] = float(1.0 / (1.0 + nativeRnnExp(-double(pre))));
            }
            hidden.swap(next);

            uint32_t best = 0;
            for (uint32_t r = 0; r < labels_.size(); ++r) {
                float s = 0.0f;
                for (uint32_t c = 0; c < hiddenSize_; ++c) s = s + (matrices_[4].at(r, c) * hidden[c]);
                scores[r] = std::max(-50.0f, std::min(50.0f, s));
                if (r > 0 && scores[r] > scores[best]) best = r;
            }
            float total = 0.0f;
            for (float s : scores) total = total + float(nativeRnnExp(double(s - scores[best])));
            const float confidence = float(nativeRnnExp(0.0) * (1.0 / double(total)));
            preds[pos] = best;
            if (pos > 0 && pos < n - 1) out.push_back({labels_[best], confidence});
        }
        return out;
    }

    std::vector<std::u16string> predict(const std::vector<std::u16string>& words) const {
        const auto details = predictDetails(words);
        std::vector<std::u16string> out;
        out.reserve(details.size());
        for (const auto& d : details) out.push_back(d.label);
        return out;
    }
};

// 原 229940 规则路径及 22b0a0 英文神经路径，共享候选分类与变体回填
inline std::vector<PosToken> tagPosTokens(std::vector<PosToken> tokens,
                                          const PosDefinitions& definitions,
                                          const PosRules& rules,
                                          bool useContext = true,
                                          bool preserveTag = false,
                                          const RnnModel* rnnModel = nullptr) {
    for (auto& tok : tokens) {
        if (tok.kind == 3) continue;
        const uint16_t first = tok.candidates.empty() ? definitions.defaultTag() : tok.candidates[0];
        tok.kind = (first == definitions.defaultTag()) ? 2 : (tok.candidates.size() == 1 ? 3 : 1);
        if (!preserveTag) tok.tag = first;
    }
    if (!preserveTag) applyPosLexical(tokens, rules.lexical);
    if (rnnModel != nullptr) {
        std::vector<std::u16string> lowerWords;
        lowerWords.reserve(tokens.size());
        for (const auto& tok : tokens) {
            std::u16string lw = tok.word;
            for (char16_t& c : lw) if (c >= u'A' && c <= u'Z') c = char16_t(c + 32);
            lowerWords.push_back(std::move(lw));
        }
        const auto preds = rnnModel->predict(lowerWords);
        for (size_t i = 0; i < preds.size() && i < tokens.size(); ++i) {
            auto& tok = tokens[i];
            if (tok.kind == 3 || preds[i] == u"O") continue;
            uint32_t tagVal = 0;
            for (char16_t c : preds[i]) {
                require(c >= u'0' && c <= u'9', "RNN POS 标签无效");
                tagVal = tagVal * 10 + uint32_t(c - u'0');
            }
            const uint16_t tag = uint16_t(tagVal);
            const bool allowed = (tok.kind == 1)
                ? (std::find(tok.candidates.begin(), tok.candidates.end(), tag) != tok.candidates.end())
                : (tok.tag == definitions.defaultTag());
            if (allowed) tok.tag = tag;
        }
    }
    if (useContext) applyPosContext(tokens, rules.context);
    for (auto& tok : tokens) {
        if (tok.kind == 2 || (tok.kind == 3 && tok.candidates.size() != 1)) continue;
        if (!definitions.isBase(tok.tag)) { tok.tag = definitions.defaultTag(); continue; }
        for (uint16_t v : tok.variants) {
            if (definitions.base(v) == tok.tag) { tok.tag = v; break; }
        }
    }
    return tokens;
}

} // namespace cpp_frontend
