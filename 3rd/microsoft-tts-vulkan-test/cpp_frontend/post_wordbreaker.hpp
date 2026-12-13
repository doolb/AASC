#pragma once
// 纯 C++17 原 CVocabTrie、POSTWORDBREAKER 后分词规则重写与规范化词链管线
// 复刻 native_vocab_trie.mjs、native_post_wordbreaker.mjs、native_post_rule.mjs、
// native_post_rewrite.mjs、native_post_origin.mjs、native_post_validation.mjs、
// native_word_text.mjs、native_post_pipeline.mjs、native_normalized_origins.mjs。

#include "fst_whitelist.hpp"
#include "ne_detector.hpp"
#include "wordbreaker.hpp"
#include <algorithm>
#include <array>
#include <cstdint>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>
#include <unordered_map>
#include <unordered_set>
#include <vector>

namespace cpp_frontend {

// 原 0665c4 BMP 大小写字母谓词（与 chinese_tone.mjs isNativeCasedCharacter 65536 项一致）
inline bool isCasedCharacter(uint16_t code) {
    static constexpr detail::U16Range kCased[] = {
        {65,90},{97,122},{170,170},{181,181},{186,186},{192,214},{216,246},{248,442},{444,447},{452,659},
        {662,687},{880,883},{886,887},{891,893},{895,895},{902,902},{904,906},{908,908},{910,929},{931,1013},
        {1015,1153},{1162,1327},{1329,1366},{1376,1416},{4256,4293},{4295,4295},{4301,4301},{4304,4346},{4349,4351},{5024,5109},
        {5112,5117},{7296,7306},{7312,7354},{7357,7359},{7424,7467},{7531,7543},{7545,7578},{7680,7957},{7960,7965},{7968,8005},
        {8008,8013},{8016,8023},{8025,8025},{8027,8027},{8029,8029},{8031,8061},{8064,8116},{8118,8124},{8126,8126},{8130,8132},
        {8134,8140},{8144,8147},{8150,8155},{8160,8172},{8178,8180},{8182,8188},{8305,8305},{8319,8319},{8450,8450},{8455,8455},
        {8458,8467},{8469,8469},{8473,8477},{8484,8484},{8486,8486},{8488,8488},{8490,8493},{8495,8500},{8505,8505},{8508,8511},
        {8517,8521},{8526,8526},{8579,8580},{11264,11387},{11390,11492},{11499,11502},{11506,11507},{11520,11557},{11559,11559},{11565,11565},
        {42560,42605},{42624,42651},{42786,42863},{42865,42887},{42891,42894},{42896,42972},{42997,42998},{43002,43002},{43824,43866},{43872,43880},
        {43888,43967},{64256,64262},{64275,64279},{65313,65338},{65345,65370}
    };
    return detail::inRanges(kCased, sizeof(kCased) / sizeof(detail::U16Range), code);
}

// 原 0684f4 / 1e4e74 普通词文本变换（与 native_word_text.mjs 一致）
inline std::u16string transformWordText(std::u16string_view text) {
    require(!text.empty() && text.size() <= 512, "原普通词文本无效");
    struct NfdPair { uint16_t base, mark, composed; };
    static constexpr NfdPair kNfdPairs[] = {
        {65,768,192},{65,769,193},{65,770,194},{65,771,195},{65,776,196},{65,778,197},{67,807,199},
        {69,768,200},{69,769,201},{69,770,202},{69,776,203},{73,768,204},{73,769,205},{73,770,206},
        {73,776,207},{78,771,209},{79,768,210},{79,770,212},{79,771,213},{79,776,214},{85,768,217},
        {85,769,218},{85,770,219},{85,776,220},{89,769,221},{97,768,224},{97,769,225},{97,770,226},
        {97,771,227},{97,776,228},{97,778,229},{99,807,231},{101,768,232},{101,769,233},{101,770,234},
        {101,776,235},{105,768,236},{105,769,237},{105,770,238},{105,776,239},{110,771,241},{111,768,242},
        {111,769,243},{111,770,244},{111,771,245},{111,776,246},{117,768,249},{117,769,250},{117,770,251},
        {117,776,252},{121,769,253},{121,776,255}
    };
    static constexpr const char16_t* kLigatures[] = {u"ff", u"fi", u"fl", u"ffi", u"ffl", u"st", u"st"};
    std::u16string out;
    out.reserve(text.size());
    for (size_t i = 0; i < text.size(); ++i) {
        const uint16_t code = text[i];
        if (code == 0xad) continue;
        if (code >= 0xfb00 && code <= 0xfb06) { out.append(kLigatures[code - 0xfb00]); continue; }
        if (i + 1 < text.size()) {
            const uint16_t next = text[i + 1];
            bool paired = false;
            if (next >= 768 && next <= 807) {
                for (const auto& p : kNfdPairs) {
                    if (p.base == code && p.mark == next) {
                        out.push_back(char16_t(p.composed));
                        ++i;
                        paired = true;
                        break;
                    }
                }
            }
            if (paired) continue;
        }
        if (code == 0x2b9 || code == 0x2bc || code == 0x2018 || code == 0x2019 || code == 0x2032 || code == 0xff07) {
            out.push_back(u'\'');
        } else if (code == 0x2ba || code == 0x2ee || code == 0x201c || code == 0x201d || code == 0x2033 || code == 0xff02) {
            out.push_back(u'"');
        } else {
            out.push_back(char16_t(code));
        }
    }
    return out;
}

// 原 CVocabTrie 只读零拷贝解析器（与 native_vocab_trie.mjs 完全一致）
class VocabTrie {
    struct Table { size_t start = 0; size_t size = 0; };
    struct Cursor { size_t at = 0; size_t end = 0; };
    struct Node { char16_t ch = 0; uint32_t flags = 0; uint32_t descendants = 0; size_t payload = 0; };

    ResourceSlice bytes_;
    uint32_t count_ = 0;
    size_t stream_ = 0;
    std::array<std::vector<uint16_t>, 4> thresholds_;
    std::array<Table, 4> tables_;

    uint32_t tableValue(size_t t, uint32_t index) const {
        require(index < tables_[t].size, "VocabTrie 表索引越界");
        return bytes_.u32(tables_[t].start + size_t(index) * 4);
    }

    uint32_t decodeCode(Cursor& cursor, size_t table) const {
        uint32_t total = 0;
        size_t idx = 0;
        uint32_t val = bytes_.u8(cursor.at++);
        const auto& th = thresholds_[table];
        while (true) {
            require(idx < th.size() && idx < 8, "VocabTrie 阈值表越界");
            const uint16_t limit = th[idx++];
            require(limit != 0, "VocabTrie 阈值无效");
            if (val < limit) return (total + val) & 65535u;
            total += limit;
            val = ((val - limit) * 256u + bytes_.u8(cursor.at++)) & 65535u;
        }
    }

    Node readNode(Cursor& cursor) const {
        const uint32_t packed = tableValue(0, decodeCode(cursor, 0));
        const uint32_t flags = packed >> 16;
        const uint32_t kind = flags & 0x1c0u;
        require((flags & ~0x1d7u) == 0 && (kind == 0 || kind == 0x40 || kind == 0x80 || kind == 0x100),
                "VocabTrie 节点标志无效");
        uint32_t desc = 0;
        if (flags & 4u) {
            const uint8_t first = bytes_.u8(cursor.at++);
            desc = first;
            if (first >= 192) {
                const uint8_t b1 = bytes_.u8(cursor.at++);
                const uint8_t b2 = bytes_.u8(cursor.at++);
                desc = (((uint32_t(first & 63u) << 7) | uint32_t(b1 & 127u)) << 8) | b2;
            } else if (first >= 128) {
                const uint8_t b1 = bytes_.u8(cursor.at++);
                desc = (uint32_t(first & 127u) << 8) | b1;
            }
        }
        return {char16_t(packed & 65535u), flags, desc, cursor.at};
    }

    void skipNode(Cursor& cursor, const Node& item) const {
        const uint32_t kind = item.flags & 0x1d0u;
        if (kind == 0x10u) {
            const uint32_t off = tableValue(3, decodeCode(cursor, 3));
            cursor.end = (cursor.end ? cursor.end : cursor.at) + off;
            bytes_.range(cursor.end, 0);
        } else if (kind == 0x50u) {
            cursor.end = cursor.at;
        } else if (kind == 0x90u) {
            (void)decodeCode(cursor, 2);
        } else if (kind == 0x110u) {
            bytes_.range(cursor.at, 3);
            cursor.at += 3;
        }
    }

    size_t childOffset(const Cursor& cursor, const Node& item) const {
        const uint32_t kind = item.flags & 0x1c0u;
        if (kind == 0) return cursor.end;
        if (kind == 0x40u) return item.payload;
        if (kind == 0x80u) {
            Cursor tmp{item.payload, 0};
            return stream_ + tableValue(2, decodeCode(tmp, 2));
        }
        bytes_.range(item.payload, 3);
        const uint32_t be24 = (uint32_t(bytes_.data[item.payload]) << 16) |
                              (uint32_t(bytes_.data[item.payload + 1]) << 8) |
                              uint32_t(bytes_.data[item.payload + 2]);
        return stream_ + be24;
    }

public:
    VocabTrie() = default;

    static VocabTrie parse(const ResourceSlice& bytes) {
        require(bytes && bytes.size >= 48 && bytes.size <= 16 * 1024 * 1024, "原词汇Trie大小无效");
        VocabTrie trie;
        trie.bytes_ = bytes;
        require(bytes.u16(0) <= 1, "原词汇Trie版本无效");
        trie.count_ = bytes.u32(20);
        trie.stream_ = bytes.u32(40);
        require(trie.count_ > 0 && trie.count_ <= 1000000 && trie.stream_ >= 48 && trie.stream_ < bytes.size,
                "原词汇Trie头无效");
        size_t at = 48;
        for (size_t i = 0; i < 4; ++i) {
            const uint16_t sz = bytes.u16(12 + i * 2);
            bytes.range(at, size_t(sz) * 2);
            trie.thresholds_[i].resize(sz);
            for (uint16_t j = 0; j < sz; ++j) trie.thresholds_[i][j] = bytes.u16(at + size_t(j) * 2);
            at = ((at + size_t(sz) * 2 + 3) / 4) * 4;
        }
        static constexpr size_t kFields[3] = {28, 32, 36};
        for (size_t i = 0; i < 3; ++i) {
            const uint32_t sz = bytes.u32(kFields[i]);
            bytes.range(at, size_t(sz) * 4);
            trie.tables_[i] = {at, sz};
            at += size_t(sz) * 4;
        }
        require(at <= trie.stream_ && ((trie.stream_ - at) % 4) == 0, "原词汇Trie流偏移无效");
        trie.tables_[3] = {at, (trie.stream_ - at) / 4};
        return trie;
    }

    uint32_t count() const { return count_; }

    struct LookupResult { int32_t index = -1; size_t matched = 0; };

    LookupResult lookup(std::u16string_view text) const {
        require(!text.empty() && text.size() <= 512, "词汇查询输入无效");
        Cursor cursor{stream_, 0};
        int32_t rank = -1;
        size_t pos = 0;
        LookupResult ans{-1, 0};
        for (int steps = 0; steps < 200000; ++steps) {
            const Node item = readNode(cursor);
            if (item.flags & 1u) ++rank;
            skipNode(cursor, item);
            if (item.ch != text[pos]) {
                rank += int32_t(item.descendants);
                if (item.flags & 2u) return ans;
                continue;
            }
            ++pos;
            if (item.flags & 1u) {
                require(rank >= 0 && uint32_t(rank) < count_, "VocabTrie 排名越界");
                ans = {rank, pos};
            }
            if (pos == text.size() || !(item.flags & 0x10u)) return ans;
            cursor.at = childOffset(cursor, item);
            cursor.end = 0;
            bytes_.range(cursor.at, 1);
        }
        throw std::runtime_error("VocabTrie 查询超时");
    }

    std::u16string wordAt(uint32_t rank) const {
        require(rank < count_, "词汇索引无效");
        Cursor cursor{stream_, 0};
        std::u16string word;
        for (int steps = 0; steps < 200000; ++steps) {
            const Node item = readNode(cursor);
            if (item.flags & 1u) {
                if (rank == 0) { word.push_back(item.ch); return word; }
                --rank;
            }
            skipNode(cursor, item);
            const bool descend = rank < item.descendants || (item.flags & 2u) != 0;
            if (rank >= item.descendants) rank -= item.descendants;
            if (descend) {
                require((item.flags & 0x10u) != 0 && word.size() < 511, "VocabTrie wordAt 越界");
                word.push_back(item.ch);
                cursor.at = childOffset(cursor, item);
                cursor.end = 0;
                bytes_.range(cursor.at, 1);
            }
        }
        throw std::runtime_error("VocabTrie wordAt 超时");
    }

    template <typename Fn>
    void forEachWord(Fn&& fn, size_t maximumSteps = 2000000) const {
        struct Frame { Cursor cursor; std::u16string prefix; };
        std::vector<Frame> stack;
        stack.push_back({{stream_, 0}, {}});
        uint32_t rank = 0;
        while (!stack.empty()) {
            require(maximumSteps-- > 0 && stack.size() <= 1024, "VocabTrie 枚举超限");
            Frame frame = std::move(stack.back());
            stack.pop_back();
            const Node item = readNode(frame.cursor);
            if (item.flags & 1u) {
                require(rank < count_, "VocabTrie 枚举计数越界");
                std::u16string w = frame.prefix;
                w.push_back(item.ch);
                fn(rank++, w);
            }
            skipNode(frame.cursor, item);
            if (!(item.flags & 2u)) stack.push_back({frame.cursor, frame.prefix});
            if (item.flags & 0x10u) {
                require(frame.prefix.size() < 511, "VocabTrie 词长超限");
                std::u16string nextPrefix = frame.prefix;
                nextPrefix.push_back(item.ch);
                stack.push_back({{childOffset(frame.cursor, item), 0}, std::move(nextPrefix)});
            }
        }
        require(rank == count_, "VocabTrie 枚举总数不匹配");
    }
};

// 从词典属性表和基础词性表解析 pos / NUM_multiplicative / unknown 编号（零大块拷贝）
struct PosDefinitionsIds {
    uint16_t posAttributeId = 65535;
    uint16_t forbiddenTagId = 65535;
    uint16_t defaultTag = 65535;

    static PosDefinitionsIds load(const LanguageResources& container) {
        const auto lex = container.find("461fd77bb1e76445adee81354818a303", "029ca9f9906586459eb4457690c1a3c4", 32 * 1024 * 1024);
        const auto bases = container.find("d1d11ff8ec6f0d4e8893f4b94152d5b0", "b24813ed15faea499914b2633324ee48", 65536);
        require(bool(lex) && bool(bases) && lex.size >= 0xa4 && bases.size >= 4, "词性定义资源缺失");
        const auto seg = [&](size_t field) {
            return lex.sub(lex.u32(field), lex.u32(field + 4));
        };
        const auto huffman = seg(0x68), records = seg(0x78), stream = seg(0x88);
        const uint32_t leaves = huffman.u32(0), root = huffman.u32(8);
        const size_t tree = 12 + size_t(leaves) * 2;
        const auto decodeName = [&](uint32_t bitPos) {
            std::string val;
            for (int i = 0; i <= 1024; ++i) {
                uint32_t node = root;
                while (huffman.u16(tree + size_t(node) * 4) != 65535) {
                    const uint32_t bit = (stream.u32((bitPos >> 5) * 4) >> (bitPos & 31)) & 1u;
                    node = huffman.u16(tree + size_t(node) * 4 + bit * 2);
                    ++bitPos;
                }
                const uint16_t code = huffman.u16(12 + size_t(node) * 2);
                if (code == 0) return val;
                val.push_back(char(code & 0xff));
            }
            throw std::runtime_error("词性属性名过长");
        };
        const size_t attrCount = records.size / 10;
        std::vector<uint16_t> parents(attrCount);
        std::vector<std::string> names(attrCount);
        PosDefinitionsIds out{};
        for (size_t i = 0; i < attrCount; ++i) {
            parents[i] = records.u16(i * 10 + 4);
            names[i] = decodeName(records.u32(i * 10 + 6));
            std::string lo = names[i];
            for (char& c : lo) if (c >= 'A' && c <= 'Z') c = char(c + 32);
            if (lo == "pos") out.posAttributeId = uint16_t(i);
            if (names[i] == "NUM_multiplicative") out.forbiddenTagId = uint16_t(i);
        }
        require(out.posAttributeId != 65535 && out.forbiddenTagId != 65535, "未找到 pos 或 NUM_multiplicative 属性");
        for (size_t i = 0; i < attrCount; ++i) {
            if (names[i] == "unknown" && parents[i] == out.posAttributeId) {
                out.defaultTag = uint16_t(i);
                break;
            }
        }
        require(out.defaultTag != 65535, "未找到 unknown 默认词性");
        return out;
    }
};

// 原 POSTWORDBREAKER 后分词模型（只读 mmap 切片 + 模板匹配器）
class PostWordbreaker {
    struct TemplateEntry {
        uint32_t index = 0;
        std::u16string pattern;
        std::u16string before;
        std::u16string after;
    };

    ResourceSlice bytes_;
    size_t trieStart_ = 0;
    size_t stringsStart_ = 0;
    uint32_t count_ = 0;
    VocabTrie trie_;
    std::vector<TemplateEntry> templates_;

public:
    PostWordbreaker() = default;

    static PostWordbreaker load(const LanguageResources& container) {
        const auto slice = container.find("f336cc998014e74bb3cd3479c7915bc7", "b57afeb1674d4a418dc3cecc2c10b191", 32 * 1024 * 1024);
        require(bool(slice), "原分词后处理资源缺失");
        return parse(slice);
    }

    static PostWordbreaker parse(const ResourceSlice& bytes) {
        require(bytes && bytes.size >= 64 && bytes.size <= 32 * 1024 * 1024, "原分词后处理资源大小无效");
        PostWordbreaker pw;
        pw.bytes_ = bytes;
        pw.trieStart_ = bytes.u32(0);
        const uint32_t trieBytes = bytes.u32(4);
        pw.count_ = bytes.u32(8);
        pw.stringsStart_ = 12 + size_t(pw.count_) * 4;
        require(pw.count_ > 0 && pw.count_ <= 1000000 && pw.stringsStart_ <= pw.trieStart_ &&
                pw.trieStart_ + trieBytes == bytes.size && (pw.trieStart_ % 2) == 0 && trieBytes >= 48,
                "原分词后处理头无效");
        pw.trie_ = VocabTrie::parse(bytes.sub(pw.trieStart_, trieBytes));
        require(pw.trie_.count() == pw.count_, "原分词后处理计数不匹配");
        // 枚举收集所有含通配符 '*' 的模板（通常仅几十条）
        pw.trie_.forEachWord([&](uint32_t idx, const std::u16string& pat) {
            const size_t star = pat.find(u'*');
            if (star == std::u16string::npos) return;
            require(pat.rfind(u'*') == star && pw.templates_.size() < 2048, "原模板格式不支持");
            pw.templates_.push_back({idx, pat, pat.substr(0, star), pat.substr(star + 1)});
        });
        return pw;
    }

    uint32_t count() const { return count_; }
    std::u16string keyAt(uint32_t index) const { return trie_.wordAt(index); }

    std::u16string replacementAt(uint32_t index) const {
        require(index < count_, "替换表索引越界");
        const uint32_t offset = bytes_.u32(12 + size_t(index) * 4);
        const size_t start = stringsStart_ + offset;
        require((offset % 2) == 0 && start + 2 <= trieStart_, "替换串偏移无效");
        size_t end = start;
        while (end + 2 <= trieStart_ && bytes_.u16(end) != 0 && end - start <= 1024) end += 2;
        require(end + 2 <= trieStart_ && end - start <= 1024 && bytes_.u16(end) == 0, "替换串终止无效");
        return bytes_.utf16(start, end - start);
    }

    struct LongestMatch {
        uint32_t index = 0;
        size_t length = 0;
        std::u16string pattern;
        std::u16string replacement;
        bool wordBoundary = false;
    };

    std::optional<LongestMatch> longest(std::u16string_view key) const {
        const auto res = trie_.lookup(key);
        if (res.index < 0) return std::nullopt;
        return LongestMatch{uint32_t(res.index), res.matched, std::u16string(key.substr(0, res.matched)),
                            replacementAt(uint32_t(res.index)),
                            res.matched == key.size() || key[res.matched] == u','};
    }

    struct TemplateMatch {
        uint32_t index = 0;
        size_t consumed = 0;
        std::vector<std::pair<size_t, size_t>> captures;
    };

    // 等价于 JS RegExp(`^${escape(before)}(.+)${escape(after)}`, 's') 的贪婪匹配
    std::optional<TemplateMatch> matchTemplate(std::u16string_view key) const {
        require(!key.empty() && key.size() <= 512, "原模板查询输入无效");
        const size_t starPos = key.find(u'*');
        const std::u16string_view literal = (starPos == std::u16string_view::npos) ? key : key.substr(0, starPos);
        const auto raw = !literal.empty() ? trie_.lookup(literal) : VocabTrie::LookupResult{-1, 0};
        bool hasBest = raw.index >= 0;
        uint32_t bestIndex = hasBest ? uint32_t(raw.index) : 0;
        size_t bestConsumed = hasBest ? raw.matched : 0;
        bool bestLiteral = hasBest;
        size_t bestSpec = hasBest ? raw.matched : 0;
        std::vector<std::pair<size_t, size_t>> bestCaptures;

        for (const auto& t : templates_) {
            if (key.size() < t.before.size() + 1 + t.after.size()) continue;
            if (key.substr(0, t.before.size()) != t.before) continue;
            size_t capEnd = 0;
            if (t.after.empty()) {
                capEnd = key.size();
            } else {
                // 贪婪 (.+) 等价于从最右侧寻找 after（且捕获长度 >= 1）
                const size_t pos = key.rfind(t.after);
                if (pos == std::u16string_view::npos || pos < t.before.size() + 1) continue;
                capEnd = pos;
            }
            const size_t consumed = capEnd + t.after.size();
            const size_t spec = t.pattern.size() - 1;
            const bool better = !hasBest || consumed > bestConsumed ||
                (consumed == bestConsumed && !bestLiteral &&
                 (spec > bestSpec || (spec == bestSpec && t.index < bestIndex)));
            if (better) {
                hasBest = true;
                bestIndex = t.index;
                bestConsumed = consumed;
                bestLiteral = false;
                bestSpec = spec;
                bestCaptures = {{t.before.size(), capEnd}};
            }
        }
        if (!hasBest) return std::nullopt;
        return TemplateMatch{bestIndex, bestConsumed, std::move(bestCaptures)};
    }
};

// 后分词词对象（与 native_post_origin.mjs / native_post_rewrite.mjs 六字段完全一致）
struct PostWord {
    std::u16string text;
    uint32_t kind = 0;
    uint16_t tag = 65535;
    uint32_t start = 0;
    uint32_t sourceLength = 0;
    bool hasAttribute = false;
};

inline int validatePostWords(std::u16string_view pattern, const PostWord* words, size_t wordCount, uint16_t forbiddenTag) {
    size_t count = 1;
    for (char16_t c : pattern) if (c == u',') ++count;
    require(count <= wordCount && count <= 5, "原后分词校验词数越界");
    const uint32_t base = words[0].start;
    int32_t accumulated = 0;
    for (size_t i = 0; i < count; ++i) {
        const auto& w = words[i];
        bool allCased = !w.text.empty();
        for (char16_t c : w.text) if (!isCasedCharacter(uint16_t(c))) { allCased = false; break; }
        if (w.kind != 0 || w.tag == forbiddenTag || allCased || w.hasAttribute) return 1;
        accumulated += int32_t(w.text.size());
        if (int32_t(w.start - base + w.sourceLength) != accumulated) return 1;
    }
    return 0;
}

struct PostRuleMatch {
    uint32_t index = 0;
    std::u16string pattern;
    std::vector<std::u16string> captures;
};

inline std::optional<PostRuleMatch> findPostRule(const PostWordbreaker& model,
                                                 const PostWord* words, size_t wordCount,
                                                 uint16_t forbiddenTag) {
    require(wordCount >= 1 && wordCount <= 5, "原后分词候选词数无效");
    std::u16string key;
    for (size_t i = 0; i < wordCount; ++i) {
        if (i) key.push_back(u',');
        key.append(words[i].text);
    }
    require(key.size() <= 512, "原后分词查询键超长");
    const auto exact = model.longest(key);
    if (exact.has_value() && exact->wordBoundary &&
        validatePostWords(exact->pattern, words, wordCount, forbiddenTag) == 0) {
        return PostRuleMatch{exact->index, exact->pattern, {}};
    }
    const auto cand = model.matchTemplate(key);
    if (!cand.has_value() || (cand->consumed != key.size() && key[cand->consumed] != u',')) return std::nullopt;
    const std::u16string pattern = model.keyAt(cand->index);
    const bool startsStar = !pattern.empty() && pattern[0] == u'*';
    std::vector<std::u16string> captures;
    for (const auto& [st, en] : cand->captures) {
        size_t end = en;
        const size_t comma = key.find(u',', st);
        if (startsStar && comma != std::u16string::npos && comma < end) return std::nullopt;
        if (!startsStar && comma == st) return std::nullopt;
        if (!startsStar && comma != std::u16string::npos && comma > st && comma < end) end = comma;
        captures.push_back(key.substr(st, end - st));
    }
    if (validatePostWords(pattern, words, wordCount, forbiddenTag) != 0) return std::nullopt;
    return PostRuleMatch{cand->index, pattern, std::move(captures)};
}

inline std::vector<PostWord> buildPostOrigin(std::u16string_view source,
                                             const std::vector<WordChainItem>& chain,
                                             uint32_t base = 0,
                                             std::optional<uint16_t> defaultTag = std::nullopt) {
    std::vector<PostWord> out;
    out.reserve(chain.size());
    size_t prev = 0;
    for (const auto& w : chain) {
        require(w.start >= prev && w.start + w.length <= source.size(), "原后分词词跨度无效");
        prev = w.start + w.length;
        const std::u16string text = transformWordText(w.text);
        require(!text.empty() && text.size() <= 512, "原后分词词文本变换无效");
        const bool promoted = (w.type == 0) && defaultTag.has_value() && containsNormalizerDigit(text);
        out.push_back({text, 0, promoted ? *defaultTag : w.tag, base + uint32_t(w.start),
                       uint32_t(w.length), w.type == 1 || promoted});
    }
    return out;
}

struct PostRewriteResult {
    std::vector<PostWord> words;
    size_t replacements = 0;
};

inline PostRewriteResult rewritePostWords(const PostWordbreaker& model,
                                          std::vector<PostWord> words,
                                          uint16_t forbiddenTag,
                                          size_t maximumSteps = 8192) {
    size_t pos = 0, steps = 0, replacements = 0;
    while (pos < words.size()) {
        require(++steps <= maximumSteps, "原后分词替换步数超限");
        const size_t win = std::min<size_t>(5, words.size() - pos);
        const auto rule = findPostRule(model, words.data() + pos, win, forbiddenTag);
        if (!rule.has_value()) { ++pos; continue; }
        size_t consumed = 1;
        for (char16_t c : rule->pattern) if (c == u',') ++consumed;
        const std::u16string raw = model.replacementAt(rule->index);
        require(!raw.empty() && raw.size() <= 512, "替换文本无效");
        std::vector<std::u16string> textParts;
        size_t startIdx = 0;
        while (true) {
            const size_t comma = raw.find(u',', startIdx);
            const std::u16string_view part = (comma == std::u16string::npos)
                ? std::u16string_view(raw).substr(startIdx)
                : std::u16string_view(raw).substr(startIdx, comma - startIdx);
            require(!part.empty(), "替换段为空");
            std::u16string expanded;
            for (size_t i = 0; i < part.size(); ++i) {
                if (part[i] == u'/' && i + 1 < part.size() && part[i + 1] >= u'1' && part[i + 1] <= u'9') {
                    const size_t capIdx = size_t(part[i + 1] - u'1');
                    require(capIdx < rule->captures.size() && !rule->captures[capIdx].empty(), "捕获引用无效");
                    expanded.append(rule->captures[capIdx]);
                    ++i;
                } else {
                    expanded.push_back(part[i]);
                }
            }
            require(!expanded.empty() && expanded.size() <= 512, "展开替换词无效");
            textParts.push_back(std::move(expanded));
            if (comma == std::u16string::npos) break;
            startIdx = comma + 1;
        }
        require(textParts.size() <= 5 && words.size() - consumed + textParts.size() <= 1024, "替换后词数超限");
        const PostWord first = words[pos];
        uint32_t curStart = first.start;
        std::vector<PostWord> changed;
        changed.reserve(textParts.size());
        for (auto& tp : textParts) {
            const uint32_t len = uint32_t(tp.size());
            changed.push_back({std::move(tp), first.kind, first.tag, curStart, len, first.hasAttribute});
            curStart += len;
        }
        words.erase(words.begin() + ptrdiff_t(pos), words.begin() + ptrdiff_t(pos + consumed));
        words.insert(words.begin() + ptrdiff_t(pos), std::make_move_iterator(changed.begin()), std::make_move_iterator(changed.end()));
        ++replacements;
        ++pos;
    }
    return {std::move(words), replacements};
}

// 规范化后词来源结构（与 native_normalized_origins.mjs 一致）
struct NormalizedOriginWord {
    std::u16string text;
    std::optional<std::u16string> attribute;
    uint16_t tag = 65535;
    uint32_t start = 0;
    uint32_t length = 0;
    bool normalizedOrigin = false;
    bool normalizedContinues = false;
    uint32_t inlineBreakMs = 0;
};

struct PostNormalizationRecord {
    std::u16string text;
    std::u16string scope;
    int status = 1;
    std::vector<std::u16string> words;
};

struct PostPipelineResult {
    std::vector<WordChainItem> chain;
    std::vector<PostWord> before;
    std::vector<PostWord> after;
    size_t replacements = 0;
    std::vector<std::u16string> prosodyWords;
    std::vector<PostNormalizationRecord> normalizations;
    std::vector<NormalizedOriginWord> origins;
};

// 阶段 2 完整后分词 + 实体规范化 + 内嵌停顿管线（复用阶段 1 WordBreaker 与 FstWhitelist）
class PostPipeline {
    const WordBreaker* breaker_ = nullptr;
    const FstWhitelist* whitelist_ = nullptr;
    const TnNetwork* tnNetwork_ = nullptr;
    PostWordbreaker postModel_;
    PosDefinitionsIds posIds_;

    static bool hasNonSpace(std::u16string_view sv) {
        for (char16_t c : sv) {
            const uint16_t u = uint16_t(c);
            const bool sp = (u <= 0x20) || (u >= 0x7f && u <= 0x9f) || (u >= 0x2000 && u <= 0x200b) || u == 0x3000;
            if (!sp) return true;
        }
        return false;
    }

public:
    PostPipeline(const LanguageResources& zhContainer,
                 const WordBreaker& breaker,
                 const FstWhitelist& whitelist,
                 const TnNetwork& tnNetwork)
        : breaker_(&breaker),
          whitelist_(&whitelist),
          tnNetwork_(&tnNetwork),
          postModel_(PostWordbreaker::load(zhContainer)),
          posIds_(PosDefinitionsIds::load(zhContainer)) {}

    const PosDefinitionsIds& posIds() const { return posIds_; }
    const PostWordbreaker& postModel() const { return postModel_; }

    PostPipelineResult prepareProsody(std::u16string_view source, uint32_t base = 0) const {
        require(!source.empty() && source.size() <= 1024, "后分词管线输入无效");
        const auto segWords = breaker_->segment(std::u16string(source));
        std::vector<TextSpan> spans;
        spans.reserve(segWords.size());
        size_t pos = 0;
        for (const auto& w : segWords) {
            const size_t st = source.find(w, pos);
            require(st != std::u16string_view::npos && !hasNonSpace(source.substr(pos, st - pos)), "分词跨度对齐失败");
            pos = st + w.size();
            spans.push_back({uint32_t(st), uint32_t(w.size()), 0});
        }
        require(!hasNonSpace(source.substr(pos)), "分词末尾存在未覆盖非空字符");

        const auto wlMatches = whitelist_->findMatches(std::u16string(source));
        std::vector<std::pair<size_t, size_t>> wlPairs;
        wlPairs.reserve(wlMatches.size());
        for (const auto& m : wlMatches) wlPairs.emplace_back(m[0], m[1]);

        auto chain = buildWordChain(source, spans, wlPairs, [&](std::u16string_view sub) {
            return findNe(*tnNetwork_, sub, posIds_.posAttributeId);
        });
        auto before = buildPostOrigin(source, chain, base, posIds_.defaultTag);
        auto rewritten = rewritePostWords(postModel_, before, posIds_.forbiddenTagId);

        PostPipelineResult res{};
        res.chain = std::move(chain);
        res.before = std::move(before);
        res.after = std::move(rewritten.words);
        res.replacements = rewritten.replacements;

        for (const auto& w : res.after) {
            if (!w.hasAttribute) {
                res.prosodyWords.push_back(w.text);
                res.origins.push_back({w.text, std::nullopt, w.tag, w.start, w.sourceLength, false, false, 0});
                continue;
            }
            const WordChainItem* entity = nullptr;
            for (const auto& item : res.chain) {
                if (item.type == 1 && (base + uint32_t(item.start)) == w.start && item.text == w.text) {
                    entity = &item;
                    break;
                }
            }
            std::u16string scope;
            if (entity) scope = entity->category;
            else if (containsNormalizerDigit(w.text)) scope = u"sp:default";
            require(!scope.empty(), "未找到待规范化词的域");

            auto norm = normalizeEntity(*tnNetwork_, w.text, scope);
            res.normalizations.push_back({w.text, scope, norm.status, norm.words});
            if (norm.status == 0) {
                auto items = stripInlineBreaks(norm.words);
                require(!items.empty() && items.size() <= 127, "规范化展开词数无效");
                for (size_t i = 0; i < items.size(); ++i) {
                    res.prosodyWords.push_back(items[i].text);
                    res.origins.push_back({items[i].text, scope, items.size() == 1 ? w.tag : uint16_t(65535),
                                           w.start, w.sourceLength, true, i + 1 < items.size(), items[i].inlineBreakMs});
                }
            } else {
                res.prosodyWords.push_back(w.text);
                res.origins.push_back({w.text, scope, w.tag, w.start, w.sourceLength, false, false, 0});
            }
            require(res.prosodyWords.size() <= 1024, "韵律词数超限");
        }
        return res;
    }
};

} // namespace cpp_frontend
