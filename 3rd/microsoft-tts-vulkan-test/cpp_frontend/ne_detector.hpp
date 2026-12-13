#pragma once
// 纯 C++17 原 CNEDetector 实体识别、跨度合并/裁剪、词链组合、实体规范化与内嵌停顿剥离
// 复刻 native_ne_detector.mjs、native_span_merge.mjs、native_word_spans.mjs、
// native_word_chain.mjs、native_normalizer.mjs、native_normalized_origins.mjs。

#include "tn_matcher.hpp"
#include <algorithm>
#include <cstdint>
#include <functional>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>
#include <unordered_map>
#include <unordered_set>
#include <vector>

namespace cpp_frontend {

struct NeAttribute { uint16_t group = 0; uint16_t value = 0; };

struct NeSelectedOutput {
    std::u16string scope;
    std::vector<NeAttribute> attributes;
};

// 按完整路径代价及原首个同代价次序选择唯一顶层作用域
inline NeSelectedOutput selectNeOutput(const TnNetwork& network, const TnRenderedGraph& graph) {
    require(graph.root >= 0 && size_t(graph.root) < graph.nodes.size() && graph.nodes.size() <= 60000,
            "特殊识别输出森林无效");
    struct TopEntry { std::u16string scope; std::vector<TnAttr12> attributes; };
    struct Choice { uint64_t cost = 0; std::vector<TopEntry> tops; };
    std::unordered_map<int32_t, Choice> memo;
    std::unordered_set<int32_t> visiting;
    size_t steps = 0;

    auto choose = [&](auto&& self, int32_t id, int depth) -> const Choice& {
        require(++steps <= 200000 && depth <= 512 && !visiting.count(id), "特殊识别输出森林环或预算超限");
        auto mit = memo.find(id);
        if (mit != memo.end()) return mit->second;
        const auto& node = graph.nodes[size_t(id)];
        require(node.type >= 0 && node.type <= 2, "特殊识别节点类型无效");
        visiting.insert(id);

        std::vector<const Choice*> children;
        children.reserve(node.children.size());
        for (int32_t cid : node.children) children.push_back(&self(self, cid, depth + 1));

        std::vector<const Choice*> selected;
        if (node.type == 2 && !children.empty()) {
            const Choice* best = children[0];
            for (size_t i = 1; i < children.size(); ++i) {
                if (children[i]->cost < best->cost) best = children[i];
            }
            selected.push_back(best);
        } else {
            selected = std::move(children);
        }

        Choice res{};
        res.cost = node.cost;
        if (node.scopeFlag == 1) {
            res.tops.push_back({network.ruleScope(node.rule), node.attributes});
        }
        for (const Choice* ch : selected) {
            res.cost += ch->cost;
            for (const auto& t : ch->tops) res.tops.push_back(t);
        }
        require(res.tops.size() <= 1, "特殊识别输出包含不支持的多个作用域");
        visiting.erase(id);
        return memo.emplace(id, std::move(res)).first->second;
    };

    const auto& rootChoice = choose(choose, graph.root, 0);
    require(!rootChoice.tops.empty(), "特殊识别输出缺少顶层作用域");
    const auto& top = rootChoice.tops[0];
    std::vector<NeAttribute> attrs;
    attrs.reserve(top.attributes.size());
    for (const auto& item : top.attributes) {
        for (size_t i = 4; i < 12; ++i) {
            require(item[i] == (i == 8 ? 1 : 0), "特殊识别属性标志尚未支持");
        }
        attrs.push_back({uint16_t(item[0] | (uint16_t(item[1]) << 8)),
                         uint16_t(item[2] | (uint16_t(item[3]) << 8))});
    }
    return {top.scope, std::move(attrs)};
}

struct NeMatch {
    size_t start = 0;
    size_t length = 0;
    std::u16string category;
    uint16_t tag = 65535;
};

// 原 CNEDetector 普通输入实体首命中
inline std::optional<NeMatch> findNe(const TnNetwork& network, std::u16string_view text,
                                     std::optional<uint16_t> posAttributeId = std::nullopt,
                                     size_t maximumAttempts = 1024,
                                     size_t maximumTotalSteps = 2000000) {
    require(!text.empty() && text.size() <= 1024, "特殊识别输入无效");
    size_t start = 0, attempts = 0, steps = 0;
    while (start < text.size()) {
        require(++attempts <= maximumAttempts && steps < maximumTotalSteps, "特殊识别搜索预算耗尽");
        const size_t current = start;
        const std::u16string_view suffix = text.substr(current);
        TnRecognizeOptions opt{};
        opt.mode = 1;
        opt.scope = std::nullopt;
        opt.ruleMask = 1;
        opt.keepForest = true;
        opt.maximumSteps = std::min<size_t>(200000, maximumTotalSteps - steps);
        opt.acceptEnd = [&](size_t end) { return neBoundary(text, current + end, false); };
        const auto candidate = recognizeTnPrefix(network, suffix, opt);
        steps += candidate.steps;
        if (!candidate.matched) {
            start = advanceNePosition(text, start);
            continue;
        }
        const auto forest = buildTnForest(candidate, true);
        const auto graph = renderTnForest(network, suffix, forest);
        const auto selected = selectNeOutput(network, graph);
        if (!selected.scope.empty()) {
            uint16_t tag = 65535;
            if (posAttributeId.has_value()) {
                for (const auto& a : selected.attributes) {
                    if (a.group == *posAttributeId) { tag = a.value; break; }
                }
            }
            return NeMatch{start, candidate.consumed, selected.scope, tag};
        }
        start += candidate.consumed;
    }
    return std::nullopt;
}

// 原 15d718 候选跨度合并原语（保留 uint32 回绕语义）
struct TextSpan {
    uint32_t start = 0;
    uint32_t length = 0;
    uint32_t tag = 0; // 调用方可选标记
};

inline std::vector<TextSpan> mergeSpans(const std::vector<TextSpan>& existing,
                                        const std::vector<TextSpan>& incoming,
                                        size_t maximumSpans = 4096,
                                        size_t maximumComparisons = 2000000) {
    require(existing.size() + incoming.size() <= maximumSpans, "跨度列表超出预算");
    std::vector<TextSpan> combined = existing;
    if (incoming.empty()) return combined;
    size_t comparisons = 0;
    for (const auto& cand : incoming) {
        size_t idx = 0;
        while (idx < combined.size()) {
            require(++comparisons <= maximumComparisons, "跨度合并预算耗尽");
            const uint32_t end32 = combined[idx].start + combined[idx].length; // 无符号 32 位自然回绕
            if (end32 > cand.start) break;
            ++idx;
        }
        combined.insert(combined.begin() + ptrdiff_t(idx), cand);
    }
    std::vector<TextSpan> result;
    result.reserve(combined.size());
    uint32_t end = 0;
    for (const auto& sp : combined) {
        if (sp.start < end) continue;
        result.push_back(sp);
        end = sp.start + sp.length;
    }
    return result;
}

// 原 1e59bc 普通分词跨度裁剪
inline std::vector<TextSpan> clipWordSpans(const std::vector<TextSpan>& words,
                                           size_t textLength, size_t start, size_t length) {
    require(words.size() <= 4096 && length > 0 && start + length <= textLength, "词跨度查询无效");
    size_t prevEnd = 0;
    for (const auto& w : words) {
        require(w.length > 0 && w.start >= prevEnd && size_t(w.start) + w.length <= textLength, "词跨度无效或重叠");
        prevEnd = size_t(w.start) + w.length;
    }
    std::vector<TextSpan> out;
    const size_t end = start + length;
    for (const auto& w : words) {
        const size_t wEnd = size_t(w.start) + w.length;
        if (wEnd <= start) continue;
        if (w.start >= end) break;
        const size_t cStart = std::max<size_t>(start, w.start);
        const size_t cEnd = std::min<size_t>(end, wEnd);
        out.push_back({uint32_t(cStart), uint32_t(cEnd - cStart), 0});
    }
    return out;
}

// 初始词链项
struct WordChainItem {
    int type = 0; // 0=普通词, 1=特殊词(白名单/NE)
    std::u16string text;
    std::u16string category;
    uint16_t tag = 65535;
    size_t start = 0;
    size_t length = 0;
};

// 组合普通分词 + FST 白名单 + 间隙 CNEDetector 实体
inline std::vector<WordChainItem> buildWordChain(
    std::u16string_view text,
    const std::vector<TextSpan>& words,
    const std::vector<std::pair<size_t, size_t>>& whitelistMatches,
    const std::function<std::optional<NeMatch>(std::u16string_view)>& findEntity = nullptr,
    size_t maximumEntities = 256) {
    require(!text.empty() && text.size() <= 4096, "词链输入无效");
    (void)clipWordSpans(words, text.size(), 0, text.size());
    size_t prev = 0;
    for (const auto& [st, len] : whitelistMatches) {
        require(st >= prev && len >= 1 && st + len <= text.size(), "白名单跨度无效或重叠");
        prev = st + len;
    }
    std::vector<WordChainItem> result;
    const auto appendOrdinary = [&](size_t start, size_t end) {
        if (start == end) return;
        for (const auto& w : clipWordSpans(words, text.size(), start, end - start)) {
            result.push_back({0, std::u16string(text.substr(w.start, w.length)), {}, 65535, w.start, w.length});
        }
    };
    size_t entityCount = 0;
    const auto appendGap = [&](size_t start, size_t end) {
        while (findEntity && start < end) {
            const auto entity = findEntity(text.substr(start, end - start));
            if (!entity.has_value()) break;
            require(entity->length >= 1 && entity->start + entity->length <= end - start && !entity->category.empty(),
                    "实体识别返回无效跨度");
            require(++entityCount <= maximumEntities, "实体词链超出数量预算");
            const size_t at = start + entity->start;
            appendOrdinary(start, at);
            result.push_back({1, std::u16string(text.substr(at, entity->length)), entity->category, entity->tag, at, entity->length});
            start = at + entity->length;
        }
        appendOrdinary(start, end);
    };
    prev = 0;
    for (const auto& [st, len] : whitelistMatches) {
        appendGap(prev, st);
        result.push_back({1, std::u16string(text.substr(st, len)), u"WhiteListNER", 65535, st, len});
        prev = st + len;
    }
    appendGap(prev, text.size());
    return result;
}

// 原规范化数字检查（与 native_normalizer.mjs digitRanges 完全一致）
inline bool containsNormalizerDigit(std::u16string_view text) {
    static constexpr detail::U16Range kDigitRanges[] = {
        {0x0030,0x0039},{0x00b2,0x00b3},{0x00b9,0x00b9},{0x0660,0x0669},{0x06f0,0x06f9},
        {0x07c0,0x07c9},{0x0966,0x096f},{0x09e6,0x09ef},{0x0a66,0x0a6f},{0x0ae6,0x0aef},
        {0x0b66,0x0b6f},{0x0be6,0x0bef},{0x0c66,0x0c6f},{0x0ce6,0x0cef},{0x0d66,0x0d6f},
        {0x0de6,0x0def},{0x0e50,0x0e59},{0x0ed0,0x0ed9},{0x0f20,0x0f29},{0x1040,0x1049},
        {0x1090,0x1099},{0x17e0,0x17e9},{0x1810,0x1819},{0x1946,0x194f},{0x19d0,0x19d9},
        {0x1a80,0x1a89},{0x1a90,0x1a99},{0x1b50,0x1b59},{0x1bb0,0x1bb9},{0x1c40,0x1c49},
        {0x1c50,0x1c59},{0x2070,0x2070},{0x2074,0x2089},{0xa620,0xa629},{0xa8d0,0xa8d9},
        {0xa900,0xa909},{0xa9d0,0xa9d9},{0xa9f0,0xa9f9},{0xaa50,0xaa59},{0xabf0,0xabf9},
        {0xff10,0xff19}
    };
    for (char16_t c : text) {
        if (detail::inRanges(kDigitRanges, sizeof(kDigitRanges) / sizeof(detail::U16Range), uint16_t(c))) return true;
    }
    return false;
}

struct EntityNormalization {
    int status = 1; // 0=成功, 1=未规范化
    std::vector<std::u16string> words;
};

// 原实体规范化（含 scope 失败回退 sp:default）
inline EntityNormalization normalizeEntity(const TnNetwork& network, std::u16string_view text,
                                           std::u16string_view scope, size_t maximumTotalSteps = 400000) {
    require(!text.empty() && text.size() <= 1024, "实体规范化输入无效");
    size_t steps = 0;
    const auto splitSpace = [](std::u16string_view sv, std::vector<std::u16string>& dst) {
        size_t i = 0;
        while (i < sv.size()) {
            while (i < sv.size() && sv[i] == u' ') ++i;
            size_t j = i;
            while (j < sv.size() && sv[j] != u' ') ++j;
            if (j > i) dst.emplace_back(sv.substr(i, j - i));
            i = j;
        }
    };
    const auto attempt = [&](std::u16string_view activeScope) -> EntityNormalization {
        require(steps < maximumTotalSteps, "实体规范化搜索预算耗尽");
        TnRecognizeOptions opt{};
        opt.mode = 2;
        opt.scope = activeScope;
        opt.ruleMask = 1;
        opt.keepForest = true;
        opt.maximumSteps = std::min<size_t>(200000, maximumTotalSteps - steps);
        const auto cand = recognizeTnPrefix(network, text, opt);
        steps += cand.steps;
        if (!cand.matched || cand.consumed == 0) return {1, {}};
        const std::u16string output = selectTnText(renderTnForest(network, text, buildTnForest(cand, true)));
        const std::u16string_view prefix = text.substr(0, cand.consumed);
        const std::u16string_view suffix = text.substr(cand.consumed);
        size_t left = 0, right = prefix.size();
        while (left < right && isTnSpace(prefix[left])) ++left;
        while (right > left && isTnSpace(prefix[right - 1])) --right;
        if ((std::u16string_view(output) == prefix.substr(left, right - left) && containsNormalizerDigit(output)) ||
            containsNormalizerDigit(suffix)) {
            return {1, {}};
        }
        std::vector<std::u16string> words;
        splitSpace(output, words);
        splitSpace(suffix, words);
        return {0, std::move(words)};
    };
    auto first = attempt(scope);
    return first.status == 1 ? attempt(u"sp:default") : first;
}

// 剥离 TN 内嵌 [break=Nms] 停顿标记（与 native_normalized_origins.mjs 一致）
struct InlineBreakWord {
    std::u16string text;
    uint32_t inlineBreakMs = 0;
};

inline std::vector<InlineBreakWord> stripInlineBreaks(const std::vector<std::u16string>& rawWords) {
    require(rawWords.size() <= 127, "规范化词数超限");
    static constexpr std::u16string_view kPrefix = u"[break=";
    static constexpr std::u16string_view kSuffix = u"ms]";
    std::vector<InlineBreakWord> items;
    for (const auto& raw : rawWords) {
        require(!raw.empty() && raw.size() <= 256, "规范化词长度无效");
        size_t cursor = 0;
        while (cursor < raw.size()) {
            const size_t pos = raw.find(kPrefix, cursor);
            if (pos == std::u16string::npos) break;
            size_t numPos = pos + kPrefix.size();
            size_t numEnd = numPos;
            while (numEnd < raw.size() && raw[numEnd] >= u'0' && raw[numEnd] <= u'9') ++numEnd;
            if (numEnd > numPos && numEnd + kSuffix.size() <= raw.size() &&
                std::u16string_view(raw).substr(numEnd, kSuffix.size()) == kSuffix) {
                if (pos > cursor) items.push_back({raw.substr(cursor, pos - cursor), 0});
                uint32_t ms = 0;
                for (size_t k = numPos; k < numEnd; ++k) {
                    ms = ms * 10 + uint32_t(raw[k] - u'0');
                    require(ms <= 60000, "内嵌停顿时长超限");
                }
                if (!items.empty()) items.back().inlineBreakMs = ms;
                cursor = numEnd + kSuffix.size();
            } else {
                // 非法模式当作普通字符推进
                const size_t nextSearch = raw.find(kPrefix, pos + 1);
                if (nextSearch == std::u16string::npos) break;
                items.push_back({raw.substr(cursor, nextSearch - cursor), 0});
                cursor = nextSearch;
            }
        }
        if (cursor < raw.size()) items.push_back({raw.substr(cursor), 0});
    }
    return items;
}

} // namespace cpp_frontend
