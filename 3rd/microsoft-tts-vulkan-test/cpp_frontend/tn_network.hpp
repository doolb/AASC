#pragma once
// 纯 C++17 原 CTransducerNetwork 只读 mmap 解析与 NE 词边界原语
// 复刻 native_tn_network.mjs 与 native_ne_boundary.mjs，零拷贝读取语言包区段。

#include "language_resources.hpp"
#include "sentence_producer.hpp"
#include <algorithm>
#include <array>
#include <cstdint>
#include <cstring>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>
#include <vector>

namespace cpp_frontend {

namespace detail {

// 原 CRT BMP 字母集合（与 native_tn_network.mjs isNativeTnAlpha 65536 项逐项一致）
inline constexpr U16Range kTnAlpha[] = {
    {65,90},{97,122},{170,170},{181,181},{186,186},{192,214},{216,246},{248,705},{710,721},{736,740},
    {748,748},{750,750},{880,884},{886,887},{890,893},{895,895},{902,902},{904,906},{908,908},{910,929},
    {931,1013},{1015,1153},{1162,1327},{1329,1366},{1369,1369},{1376,1416},{1488,1514},{1519,1522},{1568,1610},{1646,1647},
    {1649,1747},{1749,1749},{1765,1766},{1774,1775},{1786,1788},{1791,1791},{1808,1808},{1810,1839},{1869,1957},{1969,1969},
    {1994,2026},{2036,2037},{2042,2042},{2048,2069},{2074,2074},{2084,2084},{2088,2088},{2112,2136},{2144,2154},{2160,2183},
    {2185,2191},{2208,2249},{2308,2361},{2365,2365},{2384,2384},{2392,2401},{2417,2432},{2437,2444},{2447,2448},{2451,2472},
    {2474,2480},{2482,2482},{2486,2489},{2493,2493},{2510,2510},{2524,2525},{2527,2529},{2544,2545},{2556,2556},{2565,2570},
    {2575,2576},{2579,2600},{2602,2608},{2610,2611},{2613,2614},{2616,2617},{2649,2652},{2654,2654},{2674,2676},{2693,2701},
    {2703,2705},{2707,2728},{2730,2736},{2738,2739},{2741,2745},{2749,2749},{2768,2768},{2784,2785},{2809,2809},{2821,2828},
    {2831,2832},{2835,2856},{2858,2864},{2866,2867},{2869,2873},{2877,2877},{2908,2909},{2911,2913},{2929,2929},{2947,2947},
    {2949,2954},{2958,2960},{2962,2965},{2969,2970},{2972,2972},{2974,2975},{2979,2980},{2984,2986},{2990,3001},{3024,3024},
    {3077,3084},{3086,3088},{3090,3112},{3114,3129},{3133,3133},{3160,3162},{3164,3165},{3168,3169},{3200,3200},{3205,3212},
    {3214,3216},{3218,3240},{3242,3251},{3253,3257},{3261,3261},{3292,3294},{3296,3297},{3313,3314},{3332,3340},{3342,3344},
    {3346,3386},{3389,3389},{3406,3406},{3412,3414},{3423,3425},{3450,3455},{3461,3478},{3482,3505},{3507,3515},{3517,3517},
    {3520,3526},{3585,3642},{3648,3662},{3713,3714},{3716,3716},{3718,3722},{3724,3747},{3749,3749},{3751,3760},{3762,3763},
    {3773,3773},{3776,3780},{3782,3782},{3804,3807},{3840,3840},{3904,3911},{3913,3948},{3976,3980},{4096,4138},{4159,4159},
    {4176,4181},{4186,4189},{4193,4193},{4197,4198},{4206,4208},{4213,4225},{4238,4238},{4256,4293},{4295,4295},{4301,4301},
    {4304,4346},{4348,4680},{4682,4685},{4688,4694},{4696,4696},{4698,4701},{4704,4744},{4746,4749},{4752,4784},{4786,4789},
    {4792,4798},{4800,4800},{4802,4805},{4808,4822},{4824,4880},{4882,4885},{4888,4954},{4992,5007},{5024,5109},{5112,5117},
    {5121,5740},{5743,5759},{5761,5786},{5792,5866},{5870,5880},{5888,5905},{5919,5937},{5952,5969},{5984,5996},{5998,6000},
    {6016,6067},{6103,6103},{6108,6108},{6176,6264},{6272,6312},{6314,6314},{6320,6389},{6400,6430},{6480,6509},{6512,6516},
    {6528,6571},{6576,6601},{6656,6678},{6688,6740},{6823,6823},{6917,6963},{6981,6988},{7043,7072},{7086,7087},{7098,7141},
    {7168,7203},{7245,7247},{7258,7293},{7296,7306},{7312,7354},{7357,7359},{7401,7404},{7406,7411},{7413,7414},{7418,7418},
    {7424,7615},{7680,7957},{7960,7965},{7968,8005},{8008,8013},{8016,8023},{8025,8025},{8027,8027},{8029,8029},{8031,8061},
    {8064,8116},{8118,8124},{8126,8126},{8130,8132},{8134,8140},{8144,8147},{8150,8155},{8160,8172},{8178,8180},{8182,8188},
    {8305,8305},{8319,8319},{8336,8348},{8450,8450},{8455,8455},{8458,8467},{8469,8469},{8473,8477},{8484,8484},{8486,8486},
    {8488,8488},{8490,8493},{8495,8505},{8508,8511},{8517,8521},{8526,8526},{8544,8584},{11264,11492},{11499,11502},{11506,11507},
    {11520,11557},{11559,11559},{11565,11565},{11568,11623},{11631,11631},{11648,11670},{11680,11686},{11688,11694},{11696,11702},{11704,11710},
    {11712,11718},{11720,11726},{11728,11734},{11736,11742},{11823,11823},{12293,12295},{12321,12329},{12337,12341},{12344,12348},{12353,12438},
    {12445,12447},{12449,12538},{12540,12543},{12549,12591},{12593,12686},{12704,12735},{12784,12799},{13312,19903},{19968,42124},{42192,42237},
    {42240,42508},{42512,42527},{42538,42539},{42560,42606},{42623,42653},{42656,42735},{42775,42783},{42786,42888},{42891,42972},{42993,43009},
    {43011,43013},{43015,43018},{43020,43042},{43072,43123},{43138,43187},{43250,43255},{43259,43259},{43261,43262},{43274,43301},{43312,43334},
    {43360,43388},{43396,43442},{43471,43471},{43488,43492},{43494,43503},{43514,43518},{43520,43560},{43584,43586},{43588,43595},{43616,43638},
    {43642,43642},{43646,43695},{43697,43697},{43701,43702},{43705,43709},{43712,43712},{43714,43714},{43739,43741},{43744,43754},{43762,43764},
    {43777,43782},{43785,43790},{43793,43798},{43808,43814},{43816,43822},{43824,43866},{43868,43881},{43888,44002},{44032,55203},{55216,55238},
    {55243,55291},{63744,64109},{64112,64217},{64256,64262},{64275,64279},{64285,64285},{64287,64296},{64298,64310},{64312,64316},{64318,64318},
    {64320,64321},{64323,64324},{64326,64433},{64467,64829},{64848,64911},{64914,64967},{65008,65019},{65136,65140},{65142,65276},{65313,65338},
    {65345,65370},{65382,65470},{65474,65479},{65482,65487},{65490,65495},{65498,65500}
};

inline constexpr U16Range kNeEastAsian[] = {
    {0x0e00, 0x0e5b}, {0x1100, 0x11ff}, {0x2e00, 0x9fbf},
    {0xac00, 0xd7af}, {0xf900, 0xfaff}, {0xfe30, 0xfe4f}
};

inline constexpr U16Range kNeControls[] = {
    {0x00, 0x1f}, {0x7f, 0x9f}, {0xad, 0xad}, {0x600, 0x605},
    {0x61c, 0x61c}, {0x6dd, 0x6dd}, {0x70f, 0x70f}, {0x890, 0x891}, {0x8e2, 0x8e2},
    {0x180e, 0x180e}, {0x200b, 0x200f}, {0x202a, 0x202e}, {0x2060, 0x2064}, {0x2066, 0x206f},
    {0xfeff, 0xfeff}, {0xfff9, 0xfffb}
};

} // namespace detail

inline bool isTnAlpha(uint16_t code) {
    return detail::inRanges(detail::kTnAlpha, sizeof(detail::kTnAlpha) / sizeof(detail::U16Range), code);
}

// 原 1bea20 东亚字符范围
inline bool isNeEastAsian(uint16_t code) {
    return detail::inRanges(detail::kNeEastAsian, sizeof(detail::kNeEastAsian) / sizeof(detail::U16Range), code);
}

// 原 1be984 标点位图
inline bool isNePunctuation(uint16_t code) {
    const auto mask = [&](uint16_t base, uint16_t count, uint64_t bits) {
        return code >= base && code < base + count && ((bits >> (code - base)) & 1ULL) != 0;
    };
    return mask(0x21, 0x3d, 0x140000006e0029c3ULL) || mask(0x3002, 0x1d, 0x1800f001ULL) ||
           mask(0xff01, 0x1f, 0x46000981ULL) || mask(0x2018, 0x0f, 0x4033ULL) ||
           (code >= 0x2ca && code <= 0x2cb) || code == 0x7b || code == 0x7d;
}

// 原 1be8f0 词边界对判定
inline bool neBoundaryPair(uint16_t left, uint16_t right) {
    const auto isBnd = [](uint16_t c) {
        return isTnSpace(c) ||
               detail::inRanges(detail::kNeControls, sizeof(detail::kNeControls) / sizeof(detail::U16Range), c) ||
               isNeEastAsian(c) || isNePunctuation(c);
    };
    return isBnd(left) || isBnd(right);
}

// side: true = 'start', false = 'end'
inline bool neBoundary(std::u16string_view text, size_t position, bool isStart) {
    require(text.size() <= 65535 && position <= text.size(), "特殊识别器词边界输入无效");
    if (isStart && position == 0) return true;
    if (!isStart && position == 0) return false;
    if (position == text.size()) return !isStart;
    return neBoundaryPair(text[position - 1], text[position]);
}

// 原 14aa20 普通输入带零消费推进（保留高代理项无条件跨 2 码元与 uint16 回绕）
inline size_t advanceNePosition(std::u16string_view text, size_t position) {
    require(text.size() <= 65535 && position < text.size(), "特殊识别器推进输入无效");
    const uint16_t code = text[position];
    if (code >= 0xd800 && code <= 0xdbff) return (position + 2) & 0xffff;
    size_t next = position + 1;
    if (code != 0x20) {
        while (next < text.size() && !neBoundary(text, next, true)) ++next;
    }
    while (next < text.size() && text[next] == 0x20) ++next;
    return next;
}

// TN 网络数据结构
struct TnTransition {
    uint16_t label = 0;
    uint16_t target = 0;
    uint16_t cost = 0;
};

struct TnLiteralMatch {
    uint16_t arc = 0;
    uint16_t target = 0;
    uint16_t consumed = 0;
    uint16_t cost = 0;
    uint8_t flag = 0;
};

using TnAttr12 = std::array<uint8_t, 12>;

struct TnOutputTree {
    int type = 0; // 0=leaf, 1=seq, 2=choice
    std::u16string text;
    uint16_t cost = 0;
    int brk = 0;
    uint16_t start = 65535;
    uint16_t end = 65535;
    std::vector<TnAttr12> attributes;
    std::vector<TnOutputTree> children;
};

struct TnRuleOutput {
    std::u16string name;
    std::u16string scope;
    bool top = false;
    bool output = false;
    std::vector<uint32_t> order;
    std::vector<uint32_t> inheritance;
    std::u16string script;
    std::vector<TnAttr12> attributes;
};

// 原 CTransducerNetwork 只读零拷贝解析器
class TnNetwork {
    static constexpr std::array<size_t, 8> kStrides = {64, 12, 16, 4, 28, 8, 4, 12};

    bool isEnUs_ = false;
    std::array<uint32_t, 8> counts_{};
    std::array<ResourceSlice, 8> tables_;
    std::array<ResourceSlice, 3> pools_;
    size_t byteLength_ = 0;

    size_t ruleBase(uint32_t rule) const {
        require(rule < counts_[0], "TN 规则索引越界");
        return size_t(rule) * 64;
    }

    size_t stateRecord(uint32_t rule, uint32_t state) const {
        const size_t base = ruleBase(rule);
        require(state < tables_[0].u16(base + 8), "TN 状态索引越界");
        const uint32_t index = tables_[0].u32(base + 4) + state;
        require(index < counts_[1], "TN 全局状态索引越界");
        return size_t(index) * 12;
    }

    std::u16string readPoolString(int poolIdx, uint32_t u16Offset) const {
        if (u16Offset == 0) return {};
        const auto& pool = pools_[size_t(poolIdx)];
        const size_t byteOff = size_t(u16Offset) * 2;
        require(byteOff < pool.size, "TN 字符串池偏移越界");
        size_t end = byteOff;
        while (end + 2 <= pool.size && pool.u16(end) != 0) end += 2;
        require(end + 2 <= pool.size, "TN 字符串池缺少终止符");
        return pool.utf16(byteOff, end - byteOff);
    }

    std::vector<uint32_t> readList(uint32_t byteOff) const {
        const auto& pool = pools_[2];
        require(byteOff + 8 <= pool.size && (byteOff % 4) == 0, "TN 列表偏移无效");
        const uint32_t cnt = pool.u32(byteOff);
        const size_t needed = std::max<size_t>(8, 4 + size_t(cnt) * 4);
        require(needed <= pool.size - byteOff, "TN 列表长度越界");
        std::vector<uint32_t> out(cnt);
        for (uint32_t i = 0; i < cnt; ++i) out[i] = pool.u32(byteOff + 4 + i * 4);
        return out;
    }

    std::vector<size_t> groupItems(uint32_t group) const {
        require(group < counts_[3], "TN 输出/输入组索引越界");
        const auto items = readList(tables_[3].u32(size_t(group) * 4));
        std::vector<size_t> out;
        out.reserve(items.size());
        for (uint32_t idx : items) {
            require(idx < counts_[4], "TN 项索引越界");
            out.push_back(size_t(idx) * 28);
        }
        return out;
    }

    std::vector<TnAttr12> readAttributes(uint32_t index) const {
        if (index == 0xffffffffu) return {};
        require(index < counts_[6], "TN 属性表索引越界");
        const auto items = readList(tables_[6].u32(size_t(index) * 4));
        std::vector<TnAttr12> out;
        out.reserve(items.size());
        for (uint32_t item : items) {
            require(item < counts_[7], "TN 属性记录索引越界");
            TnAttr12 attr{};
            std::memcpy(attr.data(), tables_[7].data + size_t(item) * 12, 12);
            out.push_back(attr);
        }
        return out;
    }

    TnOutputTree outputLeaf(size_t offset, std::u16string_view text, uint16_t start, uint16_t end) const {
        const uint32_t mode = tables_[4].u32(offset);
        const uint32_t kind = tables_[4].u32(offset + 4);
        std::u16string value;
        if (mode == 1) {
            require(start < text.size(), "TN mode=1 起点越界");
            size_t left = start, right = end;
            while (right > left && isTnSpace(text[right - 1])) --right;
            while (left < right && isTnSpace(text[left])) ++left;
            value.assign(text.substr(left, right - left));
            if (!value.empty() && value[0] >= u'a' && value[0] <= u'z') value[0] = char16_t(value[0] - 32);
        } else if (kind == 1) {
            const uint32_t at = tables_[4].u32(offset + 8);
            const uint16_t length = tables_[4].u16(offset + 12);
            if (at != 0) {
                require(size_t(at) * 2 + size_t(length) * 2 <= pools_[0].size, "TN 叶字符串越界");
                value = pools_[0].utf16(size_t(at) * 2, size_t(length) * 2);
            }
        } else if (kind == 2) {
            size_t left = start;
            while (left < text.size() && isTnSpace(text[left])) ++left;
            require(left <= end, "TN 叶跨度无效");
            value.assign(text.substr(left, end - left));
        } else {
            throw std::runtime_error("原TN输出外部函数尚未实现");
        }
        int brk = 0;
        if (mode == 3) brk = 1;
        else if (mode == 4) brk = 2;
        else if (mode == 5) brk = 3;
        return {0, std::move(value), tables_[4].u16(offset + 20), brk, start, end,
                readAttributes(tables_[4].u32(offset + 24)), {}};
    }

    static bool equalAsciiIgnoreCase(std::u16string_view a, const uint8_t* poolBytes, size_t byteOff, size_t len) {
        if (a.size() != len) return false;
        for (size_t i = 0; i < len; ++i) {
            uint16_t c1 = a[i];
            uint16_t c2 = uint16_t(poolBytes[byteOff + i * 2]) | (uint16_t(poolBytes[byteOff + i * 2 + 1]) << 8);
            if (c1 >= u'A' && c1 <= u'Z') c1 = uint16_t(c1 + 32);
            if (c2 >= u'A' && c2 <= u'Z') c2 = uint16_t(c2 + 32);
            if (c1 != c2) return false;
        }
        return true;
    }

    static bool equalExact(std::u16string_view a, const uint8_t* poolBytes, size_t byteOff, size_t len) {
        if (a.size() != len) return false;
        for (size_t i = 0; i < len; ++i) {
            const uint16_t c2 = uint16_t(poolBytes[byteOff + i * 2]) | (uint16_t(poolBytes[byteOff + i * 2 + 1]) << 8);
            if (a[i] != c2) return false;
        }
        return true;
    }

public:
    TnNetwork() = default;

    static TnNetwork parse(const ResourceSlice& bytes, bool isEnUs = false, uint32_t expectedVersion = 1) {
        require(bytes && bytes.size >= 76 && bytes.size <= 32 * 1024 * 1024, "原TN网络大小无效");
        TnNetwork net;
        net.isEnUs_ = isEnUs;
        net.byteLength_ = bytes.size;
        size_t pos = 0;
        const auto take = [&](size_t sz) -> ResourceSlice {
            require(sz <= bytes.size - pos, "原TN网络截断");
            auto s = bytes.sub(pos, sz);
            pos += sz;
            return s;
        };
        const auto magic = take(16);
        const auto expectedMagic = resourceGuid("7890338c86fbeb4084de7fb7add37406");
        require(std::memcmp(magic.data, expectedMagic.data(), 16) == 0, "原TN网络魔数无效");
        const uint32_t v0 = take(4).u32(0), v1 = take(4).u32(0);
        require(v0 == expectedVersion && v1 == expectedVersion, "原TN网络版本不支持");
        net.counts_[0] = take(2).u16(0);
        require(take(2).u16(0) == 0, "原TN网络保留字非零");
        for (size_t i = 1; i < 8; ++i) net.counts_[i] = take(4).u32(0);
        (void)take(4); // markers[2]
        for (size_t i = 0; i < 8; ++i) {
            require(net.counts_[i] <= 500000, "原TN表项过多");
            net.tables_[i] = take(size_t(net.counts_[i]) * kStrides[i]);
        }
        for (size_t i = 0; i < 3; ++i) {
            const uint32_t present = take(4).u32(0);
            require(present == 0 || present == 1, "原TN池标志无效");
            if (present) {
                const uint32_t sz = take(4).u32(0);
                require(sz > 0, "原TN空池非法");
                net.pools_[i] = take(sz);
            } else {
                net.pools_[i] = ResourceSlice{};
            }
            if (i < 2 && present) {
                require((net.pools_[i].size % 2) == 0 && net.pools_[i].u16(0) == 0, "原TN字符串池首项无效");
                require(net.pools_[i].u16(net.pools_[i].size - 2) == 0, "原TN字符串池未以NUL结尾");
            }
        }
        // 校验变长列表池边界
        for (size_t off = 0; off < net.pools_[2].size;) {
            require(off + 8 <= net.pools_[2].size, "原TN列表池截断");
            const uint32_t cnt = net.pools_[2].u32(off);
            const size_t sz = std::max<size_t>(8, 4 + size_t(cnt) * 4);
            require(sz <= net.pools_[2].size - off && (off != 0 || cnt == 0), "原TN列表池项无效");
            off += sz;
        }
        require(take(4).u32(0) == 0 && pos == bytes.size, "原TN尾部外部函数表未支持");
        return net;
    }

    static TnNetwork load(const LanguageResources& container, bool isEnUs = false) {
        const auto slice = container.find("ab41587d6f51c042a64cc6e3166668d2", "01078deafdb34642983625c15b96230d", 32 * 1024 * 1024);
        require(bool(slice), "原TN网络资源缺失");
        return parse(slice, isEnUs);
    }

    const std::array<uint32_t, 8>& counts() const { return counts_; }
    size_t byteLength() const { return byteLength_; }

    bool acceptsEnd(std::u16string_view text, size_t end) const {
        if (end < 1 || end > text.size()) return false;
        return !isEnUs_ || end == text.size() || !isTnAlpha(text[end - 1]) || !isTnAlpha(text[end]);
    }

    bool canStart(uint32_t rule, std::u16string_view text, size_t offset = 0, bool structured = false) const {
        const size_t base = ruleBase(rule);
        if (structured || tables_[0].u32(base + 0x38) != 0 || tables_[0].u32(base + 0x3c) != 0) return true;
        const uint32_t start = tables_[0].u32(base + 0x34);
        if (offset >= text.size() || start == 0 || size_t(start) * 2 >= pools_[0].size) return false;
        const uint16_t code = text[offset];
        for (size_t idx = size_t(start) * 2; idx + 2 <= pools_[0].size; idx += 2) {
            const uint16_t val = pools_[0].u16(idx);
            if (val == 0) return false;
            if (val == code) return true;
        }
        throw std::runtime_error("TN 首字符表缺少终止符");
    }

    bool acceptsScope(uint32_t rule, uint32_t mode = 0, const std::optional<std::u16string_view>& scope = std::nullopt) const {
        const size_t base = ruleBase(rule);
        if (tables_[0].u32(base + 32) == 0) return true;
        const uint32_t ownMode = tables_[0].u32(base + 48);
        if (mode != 0 && ownMode != 0 && mode != ownMode) return false;
        if (!scope.has_value()) return true;
        const uint32_t offset = tables_[0].u32(base + 24);
        if (offset == 0 || size_t(offset) * 2 >= pools_[0].size) return false;
        size_t end = size_t(offset) * 2;
        while (end + 2 <= pools_[0].size && pools_[0].u16(end) != 0) end += 2;
        require(end + 2 <= pools_[0].size, "TN 域字符串缺少终止符");
        return equalExact(*scope, pools_[0].data, size_t(offset) * 2, (end - size_t(offset) * 2) / 2);
    }

    bool acceptsRuleMask(uint32_t rule, uint32_t mask = 1) const {
        const size_t base = ruleBase(rule);
        const uint16_t flags = tables_[0].u16(base + 10);
        return mask == 0 || flags == 0 || ((mask & flags) != 0);
    }

    bool ruleHasScript(uint32_t rule) const {
        return tables_[0].u32(ruleBase(rule) + 20) != 0;
    }

    bool ruleIsTop(uint32_t rule) const {
        return tables_[0].u32(ruleBase(rule) + 32) != 0;
    }

    bool ruleIsOutput(uint32_t rule) const {
        return tables_[0].u32(ruleBase(rule) + 36) != 0;
    }

    std::u16string ruleScope(uint32_t rule) const {
        return readPoolString(0, tables_[0].u32(ruleBase(rule) + 24));
    }

    TnRuleOutput ruleOutput(uint32_t rule) const {
        const size_t base = ruleBase(rule);
        return {
            readPoolString(1, tables_[0].u32(base)),
            readPoolString(0, tables_[0].u32(base + 24)),
            tables_[0].u32(base + 32) != 0,
            tables_[0].u32(base + 36) != 0,
            readList(tables_[0].u32(base + 28)),
            readList(tables_[0].u32(base + 44)),
            readPoolString(0, tables_[0].u32(base + 20)),
            readAttributes(tables_[0].u32(base + 40))
        };
    }

    void transitions(uint32_t rule, uint32_t state, std::vector<TnTransition>& out, bool reverse = false) const {
        out.clear();
        const size_t base = ruleBase(rule);
        const size_t offset = stateRecord(rule, state);
        const uint32_t list = tables_[1].u32(offset + 4);
        const uint16_t count = tables_[1].u16(offset + 8);
        require(list + 8 <= pools_[2].size && count <= pools_[2].u32(list), "TN 转移列表越界");
        const uint32_t arcBase = tables_[0].u32(base + 12);
        for (uint16_t i = 0; i < count; ++i) {
            const uint32_t arc = arcBase + pools_[2].u16(list + 4 + size_t(i) * 4);
            require(arc < counts_[2], "TN 弧索引越界");
            const size_t start = size_t(arc) * 16;
            const uint16_t cost = tables_[2].u16(start + 12);
            if (cost == 65535) continue;
            out.push_back({tables_[2].u16(start + (reverse ? 10 : 8)), tables_[2].u16(start + 2), cost});
        }
    }

    void matchLiterals(uint32_t rule, uint32_t state, std::u16string_view text, size_t offset,
                       std::vector<TnLiteralMatch>& out) const {
        out.clear();
        const size_t base = ruleBase(rule);
        const size_t rec = stateRecord(rule, state);
        const uint16_t startIdx = tables_[1].u16(rec + 8);
        const uint32_t listOff = tables_[1].u32(rec + 4);
        const uint32_t listCnt = pools_[2].u32(listOff);
        require(startIdx <= listCnt, "TN 字面弧起点越界");
        const uint32_t arcBase = tables_[0].u32(base + 12);
        for (uint32_t i = startIdx; i < listCnt; ++i) {
            const uint32_t item = pools_[2].u32(listOff + 4 + size_t(i) * 4);
            const uint32_t arcIdx = arcBase + (item & 65535u);
            require(arcIdx < counts_[2], "TN 字面弧越界");
            const size_t arcOff = size_t(arcIdx) * 16;
            const uint32_t arcType = tables_[2].u32(arcOff + 4);
            require(arcType == 1 || arcType == 2, "TN 弧类型无效");
            const auto outItems = groupItems(tables_[2].u32(arcOff + 12));
            uint16_t cost = 65535;
            for (size_t o : outItems) cost = std::min(cost, tables_[4].u16(o + 20));
            if (cost == 65535) continue;
            const auto inItems = groupItems(tables_[2].u32(arcOff + 8));
            const uint16_t arcId = tables_[2].u16(arcOff);
            const uint16_t target = tables_[2].u16(arcOff + 2);
            for (size_t inOff : inItems) {
                require(tables_[4].u32(inOff + 4) == 1, "原TN词汇上下文或外部函数匹配尚未实现");
                const uint32_t at = tables_[4].u32(inOff + 8);
                const uint16_t len = tables_[4].u16(inOff + 12);
                const bool ignoreCase = tables_[4].u32(inOff + 16) != 0;
                require(size_t(at) * 2 + size_t(len) * 2 <= pools_[0].size, "TN 字面量越界");
                if (offset + len > text.size()) continue;
                const std::u16string_view cand = text.substr(offset, len);
                const bool ok = equalExact(cand, pools_[0].data, size_t(at) * 2, len) ||
                                (ignoreCase && equalAsciiIgnoreCase(cand, pools_[0].data, size_t(at) * 2, len));
                if (ok) out.push_back({arcId, target, len, cost, 0});
            }
        }
    }

    uint32_t outputGroupForArc(uint32_t rule, uint16_t arc) const {
        const size_t base = ruleBase(rule);
        require(arc < tables_[0].u16(base + 16), "TN 弧号越界");
        const uint32_t idx = tables_[0].u32(base + 12) + arc;
        require(idx < counts_[2], "TN 输出弧索引越界");
        require(tables_[2].u32(size_t(idx) * 16 + 4) == 1, "原TN上下文输出尚未实现");
        return tables_[2].u32(size_t(idx) * 16 + 12);
    }

    TnOutputTree outputGroup(uint32_t group, std::u16string_view text, uint16_t start, uint16_t end) const {
        require(start <= end && end <= text.size(), "TN 输出组跨度无效");
        const auto items = groupItems(group);
        std::vector<TnOutputTree> children;
        for (size_t off : items) {
            if (tables_[4].u16(off + 20) == 65535) continue;
            children.push_back(outputLeaf(off, text, start, end));
        }
        if (children.size() == 1) return std::move(children[0]);
        return {children.empty() ? 1 : 2, {}, 0, 0, 65535, 65535, {}, std::move(children)};
    }
};

} // namespace cpp_frontend
