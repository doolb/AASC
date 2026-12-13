#pragma once
// 纯 C++17 原 TN 前缀识别器、森林构造/剪枝（原 ucrtbase qsort 同分顺序）与输出文本选择
// 复刻 native_tn_matcher.mjs、native_tn_forest.mjs、native_tn_builder.mjs。

#include "tn_network.hpp"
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

enum class TnSourceKind : uint8_t { Seed = 0, Literal = 1, Child = 2 };

struct TnMatchSource {
    TnSourceKind kind = TnSourceKind::Seed;
    int32_t previous = -1;
    int32_t child = -1;
    uint16_t arc = 0;
    uint16_t target = 0;
    uint16_t label = 0;
    uint16_t edgeCost = 0;
    uint16_t cost = 0;

    bool sameKey(const TnMatchSource& o) const {
        return kind == o.kind && previous == o.previous && child == o.child &&
               arc == o.arc && target == o.target && label == o.label && edgeCost == o.edgeCost;
    }
};

struct TnMatchForestNode {
    int32_t id = 0;
    uint16_t rule = 0;
    uint16_t state = 0;
    uint16_t start = 0;
    uint16_t end = 0;
    uint16_t cost = 0;
    std::vector<TnMatchSource> sources;
};

struct TnMatchForest {
    int32_t root = -1;
    std::vector<TnMatchForestNode> nodes;
    size_t links = 0;
};

struct TnRecognitionResult {
    bool matched = false;
    size_t consumed = 0;
    std::optional<uint16_t> cost;
    size_t states = 0;
    size_t steps = 0;
    TnMatchForest forest;
};

struct TnRecognizeOptions {
    uint32_t mode = 2;
    std::optional<std::u16string_view> scope = std::u16string_view(u"sp:default");
    uint32_t ruleMask = 1;
    std::function<bool(size_t)> acceptEnd;
    size_t maximumStates = 60000;
    size_t maximumSteps = 200000;
    bool keepForest = false;
    size_t maximumLinks = 100000;
};

// 原 14e318 / 14c66c 有界优先队列 TN 前缀识别
inline TnRecognitionResult recognizeTnPrefix(const TnNetwork& network, std::u16string_view text,
                                             const TnRecognizeOptions& options = {}) {
    require(!text.empty() && text.size() <= 1024, "TN 前缀识别输入无效");
    require(options.maximumStates >= 1 && options.maximumStates <= 60000, "TN 状态预算无效");
    require(options.maximumSteps >= 1 && options.maximumSteps <= 200000, "TN 步骤预算无效");
    require(options.maximumLinks >= 1 && options.maximumLinks <= 100000, "TN 候选预算无效");

    struct Node {
        uint16_t rule, state, start, end, cost;
        uint64_t key;
        int32_t serial;
        uint32_t bucketId;
    };
    struct WaitingEntry { int32_t nodeSerial; TnTransition edge; };

    const auto packKey = [](uint16_t rule, uint16_t state, uint16_t start, uint16_t end) -> uint64_t {
        return (uint64_t(rule) << 48) | (uint64_t(state) << 32) | (uint64_t(start) << 16) | uint64_t(end);
    };
    const auto packRS = [](uint16_t rule, uint16_t start) -> uint32_t {
        return (uint32_t(rule) << 16) | uint32_t(start);
    };

    std::vector<Node> allNodes;
    allNodes.reserve(256);
    std::vector<std::vector<TnMatchSource>> buckets;
    if (options.keepForest) buckets.reserve(256);

    std::vector<int32_t> heap;
    heap.reserve(256);
    std::unordered_map<uint64_t, int32_t> best;
    std::unordered_map<uint32_t, std::vector<WaitingEntry>> waiting;
    std::unordered_map<uint32_t, std::vector<int32_t>> completed;

    size_t states = 0, steps = 0, links = 0;
    int32_t answer = -1;
    bool exhaustedCost = false;

    const auto tick = [&]() {
        require(++steps <= options.maximumSteps, "TN 前缀识别超出步骤预算");
    };
    const auto before = [&](int32_t a, int32_t b) {
        const auto& l = allNodes[size_t(a)];
        const auto& r = allNodes[size_t(b)];
        return l.cost < r.cost || (l.cost == r.cost && l.serial < r.serial);
    };
    const auto heapPush = [&](int32_t id) {
        size_t idx = heap.size();
        heap.push_back(id);
        while (idx > 0) {
            const size_t parent = (idx - 1) >> 1;
            if (!before(id, heap[parent])) break;
            heap[idx] = heap[parent];
            idx = parent;
        }
        heap[idx] = id;
    };
    const auto heapPop = [&]() -> int32_t {
        const int32_t first = heap[0];
        const int32_t last = heap.back();
        heap.pop_back();
        if (heap.empty()) return first;
        size_t idx = 0;
        while (idx * 2 + 1 < heap.size()) {
            size_t child = idx * 2 + 1;
            if (child + 1 < heap.size() && before(heap[child + 1], heap[child])) ++child;
            if (!before(heap[child], last)) break;
            heap[idx] = heap[child];
            idx = child;
        }
        heap[idx] = last;
        return first;
    };
    const auto attach = [&](uint32_t bucketId, const TnMatchSource& src) {
        if (!options.keepForest) return;
        auto& vec = buckets[bucketId];
        for (const auto& existing : vec) {
            if (existing.sameKey(src)) return;
        }
        require(++links <= options.maximumLinks, "TN 前缀识别超出候选预算");
        vec.push_back(src);
    };
    const auto add = [&](uint16_t rule, uint16_t state, uint16_t start, uint16_t end,
                         uint32_t cost32, TnMatchSource src) {
        tick();
        if (exhaustedCost || cost32 > 65535u) { exhaustedCost = true; return; }
        const uint16_t cost = uint16_t(cost32);
        src.cost = cost;
        const uint64_t key = packKey(rule, state, start, end);
        auto it = best.find(key);
        if (it != best.end() && allNodes[size_t(it->second)].cost <= cost) {
            attach(allNodes[size_t(it->second)].bucketId, src);
            return;
        }
        require(++states <= options.maximumStates, "TN 前缀识别超出状态预算");
        uint32_t bucketId = 0;
        if (options.keepForest) {
            if (it != best.end()) bucketId = allNodes[size_t(it->second)].bucketId;
            else { bucketId = uint32_t(buckets.size()); buckets.emplace_back(); }
        }
        const int32_t serial = int32_t(allNodes.size());
        allNodes.push_back({rule, state, start, end, cost, key, serial, bucketId});
        attach(bucketId, src);
        best[key] = serial;
        heapPush(serial);
    };
    const auto combine = [&](int32_t parentSerial, const TnTransition& edge, int32_t childSerial) {
        const Node p = allNodes[size_t(parentSerial)];
        const Node c = allNodes[size_t(childSerial)];
        TnMatchSource src{};
        src.kind = TnSourceKind::Child;
        src.previous = parentSerial;
        src.child = childSerial;
        src.target = edge.target;
        src.label = edge.label;
        src.edgeCost = edge.cost;
        add(p.rule, edge.target, p.start, c.end, uint32_t(p.cost) + edge.cost + c.cost, src);
    };

    {
        TnMatchSource seed{};
        seed.kind = TnSourceKind::Seed;
        add(0, 0, 0, 0, 0, seed);
    }

    std::vector<TnTransition> transBuf;
    std::vector<TnLiteralMatch> litBuf;
    while (!heap.empty() && !exhaustedCost) {
        tick();
        const int32_t id = heapPop();
        const Node node = allNodes[size_t(id)];
        auto bestIt = best.find(node.key);
        if (bestIt == best.end() || bestIt->second != id) continue;
        if (node.state == 65535) {
            if (node.rule == 0 && node.start == 0 &&
                network.acceptsEnd(text, node.end) &&
                (!options.acceptEnd || options.acceptEnd(node.end))) {
                if (answer < 0 || node.end > allNodes[size_t(answer)].end ||
                    (node.end == allNodes[size_t(answer)].end && node.cost < allNodes[size_t(answer)].cost)) {
                    answer = id;
                }
            }
            const uint32_t rsKey = packRS(node.rule, node.start);
            tick();
            completed[rsKey].push_back(id);
            auto wit = waiting.find(rsKey);
            if (wit != waiting.end()) {
                // 复制快照以防 add() 中扩容使引用失效
                const auto waitList = wit->second;
                for (const auto& w : waitList) combine(w.nodeSerial, w.edge, id);
            }
            continue;
        }
        network.transitions(node.rule, node.state, transBuf);
        for (const auto& edge : transBuf) {
            tick();
            if (!network.acceptsRuleMask(edge.label, options.ruleMask) ||
                !network.acceptsScope(edge.label, options.mode, options.scope) ||
                !network.canStart(edge.label, text, node.end)) continue;
            const uint32_t rsKey = packRS(edge.label, node.end);
            tick();
            waiting[rsKey].push_back({id, edge});
            auto cit = completed.find(rsKey);
            if (cit != completed.end()) {
                const auto compList = cit->second;
                for (int32_t childId : compList) combine(id, edge, childId);
            }
            TnMatchSource seed{};
            seed.kind = TnSourceKind::Seed;
            add(edge.label, 0, node.end, node.end, 0, seed);
        }
        network.matchLiterals(node.rule, node.state, text, node.end, litBuf);
        for (const auto& edge : litBuf) {
            TnMatchSource src{};
            src.kind = TnSourceKind::Literal;
            src.previous = id;
            src.arc = edge.arc;
            src.target = edge.target;
            src.edgeCost = edge.cost;
            add(node.rule, edge.target, node.start, uint16_t(node.end + edge.consumed),
                uint32_t(node.cost) + edge.cost, src);
        }
    }

    TnRecognitionResult out{};
    out.matched = (answer >= 0);
    out.consumed = answer >= 0 ? allNodes[size_t(answer)].end : 0;
    if (answer >= 0) out.cost = allNodes[size_t(answer)].cost;
    out.states = states;
    out.steps = steps;

    if (options.keepForest) {
        out.forest.root = answer;
        out.forest.links = links;
        std::vector<int32_t> pending;
        std::unordered_set<int32_t> seen;
        if (answer >= 0) pending.push_back(answer);
        for (size_t idx = 0; idx < pending.size(); ++idx) {
            const int32_t cur = pending[idx];
            if (!seen.insert(cur).second) continue;
            const Node& n = allNodes[size_t(cur)];
            const auto& srcs = buckets[n.bucketId];
            for (const auto& s : srcs) {
                if (s.previous >= 0) pending.push_back(s.previous);
                if (s.child >= 0) pending.push_back(s.child);
            }
            out.forest.nodes.push_back({cur, n.rule, n.state, n.start, n.end, n.cost, srcs});
        }
    }
    return out;
}

// 森林节点与剪枝结构
struct TnForestNode {
    bool isChoice = false; // false=sequence, true=choice
    uint16_t rule = 0;
    std::optional<uint16_t> arc;
    uint16_t start = 0;
    uint16_t end = 0;
    uint16_t cost = 0;
    std::vector<int32_t> children;
    size_t active = 0;
};

struct TnForest {
    int32_t root = -1;
    std::vector<TnForestNode> nodes;
    uint32_t expandedSize = 0;
};

// 原 1519b4 森林剪枝（精确复刻 ucrtbase qsort 同分顺序、float32 截断窗口与 1500/2000 阈值）
inline void pruneTnForestInPlace(TnForest& forest) {
    require(forest.root >= 0 && size_t(forest.root) < forest.nodes.size() && forest.nodes.size() <= 60000,
            "TN 森林格式无效");
    auto& nodes = forest.nodes;
    size_t links = 0;
    for (auto& n : nodes) {
        require(n.children.size() <= 32767 && (!n.isChoice || !n.children.empty()), "TN 森林节点无效");
        links += n.children.size();
        require(links <= 200000, "TN 森林边数超限");
        n.active = n.children.size();
    }

    std::vector<uint8_t> marks(nodes.size(), 0);
    std::vector<uint16_t> heights(nodes.size(), 0);
    std::vector<int32_t> order;
    order.reserve(nodes.size());

    auto visit = [&](auto&& self, int32_t id, int depth) -> void {
        require(depth <= 512 && marks[size_t(id)] != 1, "TN 森林存在环或深度超限");
        if (marks[size_t(id)] == 2) return;
        marks[size_t(id)] = 1;
        for (int32_t child : nodes[size_t(id)].children) {
            self(self, child, depth + 1);
            heights[size_t(id)] = std::max<uint16_t>(heights[size_t(id)], uint16_t(heights[size_t(child)] + 1));
        }
        require(heights[size_t(id)] <= 512, "TN 森林高度超限");
        marks[size_t(id)] = 2;
        order.push_back(id);
    };
    visit(visit, forest.root, 0);
    for (uint8_t m : marks) require(m == 2, "TN 森林存在不可达节点");

    // 与 native_tn_forest.mjs sortAlternatives 完全一致的 ucrtbase qsort
    auto sortAlternatives = [&](std::vector<int32_t>& vals) {
        if (vals.size() <= 1) return;
        const auto cmp = [&](int64_t l, int64_t r) -> int {
            return int(nodes[size_t(vals[size_t(l)])].cost) - int(nodes[size_t(vals[size_t(r)])].cost);
        };
        auto qsortRec = [&](auto&& self, int64_t low, int64_t high) -> void {
            if (high <= low) return;
            if (high - low < 8) {
                for (int64_t last = high; last > low; --last) {
                    int64_t worst = low;
                    for (int64_t idx = low + 1; idx <= last; ++idx) {
                        if (cmp(idx, worst) > 0) worst = idx;
                    }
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
    };

    for (int32_t id : order) {
        auto& n = nodes[size_t(id)];
        if (!n.isChoice || n.children.size() <= 2) continue;
        std::vector<int32_t> rest(n.children.begin() + 1, n.children.end());
        sortAlternatives(rest);
        std::copy(rest.begin(), rest.end(), n.children.begin() + 1);
    }

    std::vector<uint32_t> sizes(nodes.size(), 0);
    auto measure = [&]() -> uint32_t {
        std::fill(sizes.begin(), sizes.end(), 0);
        auto count = [&](auto&& self, int32_t id) -> uint32_t {
            if (sizes[size_t(id)]) return sizes[size_t(id)];
            auto& n = nodes[size_t(id)];
            uint32_t sz = n.isChoice ? 1u : 0u;
            for (size_t i = 0; i < n.active; ++i) sz = sz + self(self, n.children[i]);
            if (!n.isChoice && sz == 0) sz = 1;
            if (n.isChoice && sz > 65536u) {
                uint32_t sum = 0;
                size_t idx = 0;
                for (; idx < n.active; ++idx) {
                    sum = sum + sizes[size_t(n.children[idx])];
                    if (sum > 65535u) break;
                }
                n.active = idx > 1 ? idx - 1 : 1;
                sz = 0;
                for (size_t i = 0; i < n.active; ++i) sz = sz + sizes[size_t(n.children[i])];
            }
            sizes[size_t(id)] = sz;
            return sz;
        };
        return count(count, forest.root);
    };

    auto window = [&](float ratio) {
        for (int32_t id : order) {
            auto& n = nodes[size_t(id)];
            if (!n.isChoice) continue;
            const uint32_t cutoff = uint32_t(static_cast<int32_t>(float(n.cost) * ratio)) & 65535u;
            for (size_t i = 1; i < n.children.size(); ++i) {
                if (int64_t(cutoff) < int64_t(nodes[size_t(n.children[i])].cost) - int64_t(n.cost)) {
                    n.active = i;
                    break;
                }
            }
        }
    };

    uint32_t sz = measure();
    float low = 0.0f, high = 2.0f;
    if (sz > 2000u) {
        for (int iter = 0; iter < 10; ++iter) {
            const float ratio = (low + high) * 0.5f;
            window(ratio);
            sz = measure();
            if (sz >= 1500u && sz <= 2000u) break;
            if (sz > 2000u) high = ratio;
            else low = ratio;
        }
    }
    if (sz > 2000u) { window(0.0f); sz = measure(); }
    if (sz > 2000u) {
        for (int32_t id : order) if (nodes[size_t(id)].isChoice) nodes[size_t(id)].active = 1;
        sz = measure();
    }
    forest.expandedSize = sz;
}

// 原 14f064 / 14f3b4 来源图构造序列/选择森林
inline TnForest buildTnForest(const TnRecognitionResult& recognition, bool prune = true) {
    if (recognition.forest.root < 0) return {};
    std::unordered_map<int32_t, const TnMatchForestNode*> sourceMap;
    sourceMap.reserve(recognition.forest.nodes.size() * 2);
    for (const auto& n : recognition.forest.nodes) sourceMap[n.id] = &n;

    TnForest forest;
    std::unordered_map<int32_t, int32_t> memo;
    std::unordered_set<int32_t> visiting;
    size_t links = 0;

    auto addNode = [&](TnForestNode n) -> int32_t {
        links += n.children.size();
        require(forest.nodes.size() < 60000 && links <= 200000, "TN 构造超出预算");
        n.active = n.children.size();
        forest.nodes.push_back(std::move(n));
        return int32_t(forest.nodes.size()) - 1;
    };

    auto walk = [&](auto&& self, int32_t id, int depth) -> int32_t {
        require(depth <= 512 && !visiting.count(id), "TN 构造环或深度超限");
        auto mit = memo.find(id);
        if (mit != memo.end()) return mit->second;
        auto sit = sourceMap.find(id);
        require(sit != sourceMap.end(), "TN 构造引用无效");
        const TnMatchForestNode& sn = *sit->second;
        visiting.insert(id);

        std::vector<const TnMatchSource*> ordered;
        for (const auto& s : sn.sources) {
            if (s.kind == TnSourceKind::Seed) continue;
            if (ordered.empty() || s.cost < ordered[0]->cost) ordered.insert(ordered.begin(), &s);
            else ordered.insert(ordered.begin() + 1, &s);
        }
        std::vector<int32_t> alts;
        for (const auto* sp : ordered) {
            std::vector<int32_t> children;
            const int32_t prev = self(self, sp->previous, depth + 1);
            if (prev >= 0) children.push_back(prev);
            if (sp->kind == TnSourceKind::Child) {
                const int32_t ch = self(self, sp->child, depth + 1);
                if (ch >= 0) children.push_back(ch);
            } else {
                const auto* prior = sourceMap.at(sp->previous);
                const uint16_t prevCost = prev >= 0 ? forest.nodes[size_t(prev)].cost : 0;
                children.push_back(addNode({false, sn.rule, sp->arc, prior->end, sn.end,
                                            uint16_t((uint32_t(sp->cost) - prevCost) & 65535u), {}, 0}));
            }
            if (!children.empty()) {
                alts.push_back(addNode({false, sn.rule, std::nullopt, sn.start, sn.end, sp->cost, std::move(children), 0}));
            }
        }
        int32_t rootId = -1;
        if (alts.size() > 1) {
            rootId = addNode({true, sn.rule, std::nullopt, sn.start, sn.end, sn.cost, std::move(alts), 0});
        } else if (alts.size() == 1) {
            rootId = alts[0];
        }
        visiting.erase(id);
        memo[id] = rootId;
        return rootId;
    };

    forest.root = walk(walk, recognition.forest.root, 0);
    if (forest.root < 0) return {};
    if (prune) pruneTnForestInPlace(forest);
    return forest;
}

// 原 14f97c 渲染输出图节点
struct TnRenderedNode {
    int type = 1; // 0=leaf, 1=seq, 2=choice
    uint16_t cost = 0;
    std::u16string text;
    uint16_t rule = 65535;
    int brk = 0;
    uint16_t start = 65535;
    uint16_t end = 65535;
    int flag = 0;
    int scopeFlag = 0;
    std::vector<TnAttr12> attributes;
    std::vector<int32_t> children;
};

struct TnRenderedGraph {
    int32_t root = -1;
    std::vector<TnRenderedNode> nodes;
};

// 原 14f97c 渲染 + 规则扁平化 + 语序重排
inline TnRenderedGraph renderTnForest(const TnNetwork& network, std::u16string_view text, const TnForest& forest) {
    if (forest.root < 0) return {};
    TnRenderedGraph graph;
    std::unordered_map<int32_t, int32_t> memo;
    std::unordered_set<int32_t> visiting;

    auto addNode = [&](TnRenderedNode n) -> int32_t {
        require(graph.nodes.size() < 60000, "TN 渲染超出节点预算");
        graph.nodes.push_back(std::move(n));
        return int32_t(graph.nodes.size()) - 1;
    };

    auto applyOutputTree = [&](auto&& self, const TnOutputTree& tree, int32_t target) -> void {
        graph.nodes[size_t(target)].type = tree.type;
        graph.nodes[size_t(target)].cost = tree.cost;
        graph.nodes[size_t(target)].brk = tree.brk;
        if (tree.type == 0) {
            graph.nodes[size_t(target)].text = tree.text;
            graph.nodes[size_t(target)].start = tree.start;
            graph.nodes[size_t(target)].end = tree.end;
            if (!tree.attributes.empty()) graph.nodes[size_t(target)].attributes = tree.attributes;
        }
        std::vector<int32_t> ch;
        ch.reserve(tree.children.size());
        for (const auto& c : tree.children) {
            const int32_t cid = addNode(TnRenderedNode{});
            self(self, c, cid);
            ch.push_back(cid);
        }
        graph.nodes[size_t(target)].children = std::move(ch);
    };

    auto walk = [&](auto&& self, int32_t id, uint16_t parentRule, int inheritedFlag, bool scopeSet, int depth) -> int32_t {
        require(depth <= 512 && !visiting.count(id), "TN 渲染环或深度超限");
        auto mit = memo.find(id);
        if (mit != memo.end()) {
            graph.nodes[size_t(mit->second)].flag = inheritedFlag;
            return mit->second;
        }
        const TnForestNode& src = forest.nodes[size_t(id)];
        const TnRuleOutput rule = network.ruleOutput(src.rule);
        require(rule.script.empty(), "TN 规则脚本尚未实现");

        TnRenderedNode node{};
        node.rule = src.rule;
        node.start = src.start;
        node.end = src.end;
        node.flag = inheritedFlag;
        if (parentRule != src.rule) {
            node.attributes = rule.attributes;
            if (!scopeSet && rule.top && src.rule != 0) { node.scopeFlag = 1; scopeSet = true; }
        }
        if (rule.top && rule.output) node.flag = 1;
        const int nextFlag = node.flag;
        const int32_t target = addNode(std::move(node));
        memo[id] = target;
        visiting.insert(id);

        if (!src.children.empty()) {
            graph.nodes[size_t(target)].type = src.isChoice ? 2 : 1;
            std::vector<int32_t> ch;
            ch.reserve(src.active);
            for (size_t i = 0; i < src.active; ++i) {
                ch.push_back(self(self, src.children[i], src.rule, nextFlag, scopeSet, depth + 1));
            }
            graph.nodes[size_t(target)].children = std::move(ch);
        } else {
            require(src.arc.has_value(), "TN 叶节点缺少弧号");
            const auto tree = network.outputGroup(network.outputGroupForArc(src.rule, *src.arc), text, src.start, src.end);
            applyOutputTree(applyOutputTree, tree, target);
        }
        visiting.erase(id);
        return target;
    };

    graph.root = walk(walk, forest.root, 65535, 0, false, 0);

    size_t postSteps = 0;
    const auto tick = [&](int depth) {
        require(++postSteps <= 200000 && depth <= 512, "TN 输出后处理超出预算");
    };

    // 规则输出信息缓存，避免重复解析
    std::unordered_map<uint16_t, TnRuleOutput> ruleCache;
    const auto getRule = [&](uint16_t r) -> const TnRuleOutput& {
        auto it = ruleCache.find(r);
        if (it != ruleCache.end()) return it->second;
        return ruleCache.emplace(r, network.ruleOutput(r)).first->second;
    };

    auto flatten = [&](auto&& self, int32_t id, bool inherited, int depth) -> void {
        tick(depth);
        if (graph.nodes[size_t(id)].type == 0) return;
        const uint16_t curRule = graph.nodes[size_t(id)].rule;
        const auto& rule = getRule(curRule);
        const bool cascade = inherited || !rule.inheritance.empty();
        bool eligible = (graph.nodes[size_t(id)].type == 1 || graph.nodes[size_t(id)].children.size() == 1) &&
                        (!rule.order.empty() || cascade);
        for (size_t idx = 0; idx < graph.nodes[size_t(id)].children.size(); ++idx) {
            const int32_t childId = graph.nodes[size_t(id)].children[idx];
            const bool sameRule = graph.nodes[size_t(childId)].rule == curRule;
            self(self, childId, cascade, depth + 1);
            if (!eligible || !sameRule || !graph.nodes[size_t(childId)].attributes.empty()) continue;
            const auto& child = graph.nodes[size_t(childId)];
            const bool empty = (child.type == 0) ? (child.text.empty() && (child.brk == 0 || child.brk == 1))
                                                 : child.children.empty();
            if (empty) {
                graph.nodes[size_t(id)].cost = uint16_t((uint32_t(graph.nodes[size_t(id)].cost) + child.cost) & 65535u);
                graph.nodes[size_t(id)].type = 1;
                graph.nodes[size_t(id)].children.erase(graph.nodes[size_t(id)].children.begin() + ptrdiff_t(idx));
                if (idx == 0) { idx = size_t(-1); } else { --idx; }
                continue;
            }
            if (child.type == 1) {
                const auto grandChildren = child.children;
                const uint16_t cCost = child.cost;
                auto& node = graph.nodes[size_t(id)];
                node.type = 1;
                node.cost = uint16_t((uint32_t(node.cost) + cCost) & 65535u);
                node.children.erase(node.children.begin() + ptrdiff_t(idx));
                node.children.insert(node.children.begin() + ptrdiff_t(idx), grandChildren.begin(), grandChildren.end());
                idx = idx + grandChildren.size() - 1;
                continue;
            }
            if (child.type != 2 || graph.nodes[size_t(id)].type == 2) continue;
            const TnRenderedNode childCopy = child;
            const TnRenderedNode nodeCopy = graph.nodes[size_t(id)];
            std::vector<int32_t> alts;
            alts.reserve(childCopy.children.size());
            for (int32_t alt : childCopy.children) {
                TnRenderedNode copy = nodeCopy;
                copy.children[idx] = alt;
                alts.push_back(addNode(std::move(copy)));
            }
            graph.nodes[size_t(id)] = childCopy;
            graph.nodes[size_t(id)].children = std::move(alts);
            eligible = (graph.nodes[size_t(id)].children.size() == 1);
            idx = size_t(-1);
        }
    };
    flatten(flatten, graph.root, false, 0);

    std::unordered_set<int32_t> ordered;
    auto reorder = [&](auto&& self, int32_t id, const std::vector<uint32_t>& order, int depth) -> void {
        tick(depth);
        auto& node = graph.nodes[size_t(id)];
        if (node.type == 2) {
            const auto ch = node.children;
            const uint16_t r = node.rule;
            for (int32_t c : ch) if (graph.nodes[size_t(c)].rule == r) self(self, c, order, depth + 1);
        } else if (node.type == 1 && node.children.size() == order.size()) {
            const auto prev = node.children;
            for (size_t pos = 0; pos < order.size(); ++pos) {
                node.children[pos] = order[pos] < prev.size() ? prev[order[pos]] : prev[pos];
            }
        }
    };
    auto post = [&](auto&& self, int32_t id, bool boundary, int depth) -> void {
        tick(depth);
        const auto ch = graph.nodes[size_t(id)].children;
        const uint16_t r = graph.nodes[size_t(id)].rule;
        for (int32_t c : ch) self(self, c, graph.nodes[size_t(c)].rule != r, depth + 1);
        if (graph.nodes[size_t(id)].type == 0 || !boundary || !ordered.insert(id).second) return;
        const auto& order = getRule(r).order;
        if (!order.empty()) reorder(reorder, id, order, depth + 1);
    };
    post(post, graph.root, true, 0);
    return graph;
}

// 原 1801c7b48 最小代价路径与叶边界拼接
inline std::u16string selectTnText(const TnRenderedGraph& graph) {
    if (graph.root < 0) return {};
    struct Choice { uint64_t cost = 0; std::vector<int32_t> leaves; };
    std::unordered_map<int32_t, Choice> memo;
    std::unordered_set<int32_t> visiting;

    auto choose = [&](auto&& self, int32_t id, int depth) -> const Choice& {
        require(depth <= 512 && !visiting.count(id), "TN 选择环或深度超限");
        auto mit = memo.find(id);
        if (mit != memo.end()) return mit->second;
        const auto& node = graph.nodes[size_t(id)];
        visiting.insert(id);
        Choice res{};
        res.cost = node.cost;
        if (node.type == 0) {
            res.leaves.push_back(id);
        } else if (node.type == 1) {
            for (int32_t c : node.children) {
                const auto& ch = self(self, c, depth + 1);
                res.cost += ch.cost;
                res.leaves.insert(res.leaves.end(), ch.leaves.begin(), ch.leaves.end());
            }
        } else if (node.type == 2 && !node.children.empty()) {
            const Choice* best = nullptr;
            for (int32_t c : node.children) {
                const auto& ch = self(self, c, depth + 1);
                // 代价相等时选后者（<=），与原 1801c7b48 队列插入一致
                if (!best || ch.cost <= best->cost) best = &ch;
            }
            res.cost += best->cost;
            res.leaves = best->leaves;
        }
        require(res.leaves.size() <= 20000, "TN 选择叶数超限");
        visiting.erase(id);
        return memo.emplace(id, std::move(res)).first->second;
    };

    const auto& best = choose(choose, graph.root, 0);
    std::u16string result;
    bool pendingSpace = false, suppressSpace = false;
    for (int32_t id : best.leaves) {
        const auto& node = graph.nodes[size_t(id)];
        const auto& raw = node.text;
        if (raw.empty()) {
            if (node.brk == 3) suppressSpace = true;
            continue;
        }
        size_t left = 0, right = raw.size();
        bool leading = pendingSpace;
        while (left < right && raw[left] == u' ') { ++left; leading = true; }
        pendingSpace = false;
        while (right > left && raw[right - 1] == u' ') { --right; pendingSpace = true; }
        if (!suppressSpace && !result.empty() && (node.brk == 0 || node.brk == 2)) leading = true;
        if (left == right) {
            if (leading) pendingSpace = true;
        } else {
            if (leading && !result.empty() && result.back() != u' ') result.push_back(u' ');
            result.append(raw, left, right - left);
        }
        suppressSpace = (node.brk == 2 || node.brk == 3);
        require(result.size() <= 8192, "TN 选择文本超限");
    }
    while (!result.empty() && isTnSpace(result.back())) result.pop_back();
    return result;
}

// 规范化单个文本跨度：识别 + 森林剪枝 + 渲染 + 选出首结果
struct TnNormalizeResult {
    int status = 1; // 0=整段匹配成功, 1=未整段匹配
    std::u16string text;
};

inline TnNormalizeResult normalizeTnExact(const TnNetwork& network, std::u16string_view text,
                                          std::optional<std::u16string_view> scope = std::u16string_view(u"sp:default"),
                                          uint32_t mode = 2) {
    if (text.empty()) return {1, {}};
    TnRecognizeOptions opt{};
    opt.mode = mode;
    opt.scope = scope;
    opt.ruleMask = 1;
    opt.keepForest = true;
    const auto rec = recognizeTnPrefix(network, text, opt);
    if (!rec.matched || rec.consumed != text.size()) return {1, {}};
    const auto forest = buildTnForest(rec, true);
    const auto graph = renderTnForest(network, text, forest);
    return {0, selectTnText(graph)};
}

} // namespace cpp_frontend
