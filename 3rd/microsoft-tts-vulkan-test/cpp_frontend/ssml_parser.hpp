#pragma once
// 纯 C++17 独立 SSML/XML 子集解析器、语速解析与停顿词链投影（0dcd40 / 0ddcc8）
// 复刻 native_ssml_parser.mjs、native_ssml_prosody.mjs、native_ssml_request_encoder.mjs（语速部分）。

#include "language_resources.hpp"
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>
#include <unordered_map>
#include <unordered_set>
#include <vector>

namespace cpp_frontend {

struct ExplicitBreakSpec {
    int strength = -7; // -7=默认, -6.. -1 = x-strong..none
    std::optional<uint32_t> timeMs;
    uint32_t boundary = 0;
};

struct SsmlNode {
    int kind = 0; // 0=text, 1=break, 4=spell-out, 6=s, 7=p, 9=phoneme
    size_t start = 0;
    size_t length = 0;
    size_t sourceStart = 0;
    std::u16string text;
    std::optional<std::u16string> lang;
    std::optional<std::u16string> voice;
    std::optional<std::u16string> rate;
    std::optional<std::u16string> interpretAs;
    std::optional<std::u16string> alphabet;
    std::optional<std::u16string> ph;
    std::optional<std::u16string> style;
    std::optional<size_t> styleScope;
    std::optional<size_t> paragraph;
    std::optional<size_t> sentence;
    ExplicitBreakSpec explicitBreak;
};

// 解析 SSML <prosody rate> 为浮点倍率（与 parseNativeSsmlRate 一致）
inline double parseSsmlRate(const std::optional<std::u16string>& opt) {
    if (!opt.has_value()) return 1.0;
    const auto& v = *opt;
    if (v == u"default" || v == u"medium") return 1.0;
    if (v == u"x-slow") return 0.5;
    if (v == u"slow") return 0.75;
    if (v == u"fast") return 1.25;
    if (v == u"x-fast") return 1.5;
    require(!v.empty() && v.size() <= 32, "SSML prosody rate 无效");
    std::string asc(v.size(), '\0');
    for (size_t i = 0; i < v.size(); ++i) {
        require(v[i] < 128, "SSML prosody rate 含非 ASCII 字符");
        asc[i] = char(v[i]);
    }
    const bool pct = asc.back() == '%';
    const bool signedVal = (asc[0] == '+' || asc[0] == '-');
    std::string numStr = pct ? asc.substr(0, asc.size() - 1) : asc;
    char* endPtr = nullptr;
    const double num = std::strtod(numStr.c_str(), &endPtr);
    require(endPtr == numStr.c_str() + numStr.size() && std::isfinite(num), "SSML prosody rate 格式无效");
    const double ratio = pct ? (num / 100.0 + (signedVal ? 1.0 : 0.0)) : num;
    require(std::isfinite(ratio) && ratio >= 0.1 && ratio <= 10.0, "SSML prosody rate 超出范围");
    return ratio;
}

// 独立有界 SSML/XML 解析器（拒绝 DTD/ENTITY/PI/畸形 XML/超限输入）
inline std::vector<SsmlNode> parseSsml(std::u16string_view xml) {
    require(xml.size() <= 16384, "SSML 输入超过 16384 字符");
    const auto isValidXmlCp = [](uint32_t cp) {
        return cp == 0x9 || cp == 0xa || cp == 0xd ||
               (cp >= 0x20 && cp <= 0xd7ff) || (cp >= 0xe000 && cp <= 0xfffd) ||
               (cp >= 0x10000 && cp <= 0x10ffff);
    };
    for (size_t i = 0; i < xml.size();) {
        uint32_t cp = xml[i];
        if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < xml.size() && xml[i + 1] >= 0xdc00 && xml[i + 1] <= 0xdfff) {
            cp = 0x10000 + ((cp - 0xd800) << 10) + (xml[i + 1] - 0xdc00);
            i += 2;
        } else {
            ++i;
        }
        require(isValidXmlCp(cp), "SSML 含非法 XML 字符");
    }

    const auto decodeXml = [&](std::u16string_view raw) -> std::u16string {
        std::u16string out;
        out.reserve(raw.size());
        for (size_t i = 0; i < raw.size();) {
            if (raw[i] != u'&') { out.push_back(raw[i++]); continue; }
            const size_t semi = raw.find(u';', i + 1);
            require(semi != std::u16string_view::npos && semi > i + 1, "SSML 实体未闭合");
            const std::u16string_view name = raw.substr(i + 1, semi - i - 1);
            if (name == u"amp") out.push_back(u'&');
            else if (name == u"lt") out.push_back(u'<');
            else if (name == u"gt") out.push_back(u'>');
            else if (name == u"quot") out.push_back(u'"');
            else if (name == u"apos") out.push_back(u'\'');
            else if (name.size() >= 2 && name[0] == u'#') {
                uint32_t code = 0;
                const bool hex = name[1] == u'x';
                const size_t startIdx = hex ? 2 : 1;
                require(startIdx < name.size(), "SSML 字符引用为空");
                for (size_t k = startIdx; k < name.size(); ++k) {
                    const char16_t c = name[k];
                    uint32_t d = 0;
                    if (c >= u'0' && c <= u'9') d = uint32_t(c - u'0');
                    else if (hex && c >= u'a' && c <= u'f') d = uint32_t(c - u'a' + 10);
                    else if (hex && c >= u'A' && c <= u'F') d = uint32_t(c - u'A' + 10);
                    else throw std::runtime_error("SSML 字符引用无效");
                    code = code * (hex ? 16u : 10u) + d;
                    require(code <= 0x10ffffu, "SSML 字符引用越界");
                }
                require(isValidXmlCp(code), "SSML 字符引用非法码点");
                if (code <= 0xffffu) out.push_back(char16_t(code));
                else {
                    const uint32_t v = code - 0x10000u;
                    out.push_back(char16_t(0xd800u + (v >> 10)));
                    out.push_back(char16_t(0xdc00u + (v & 0x3ffu)));
                }
            } else {
                throw std::runtime_error("SSML 实体不受支持");
            }
            i = semi + 1;
        }
        return out;
    };

    const auto isXmlSpace = [](char16_t c) { return c == u' ' || c == u'\t' || c == u'\r' || c == u'\n'; };
    const auto isNameStart = [](char16_t c) { return (c >= u'A' && c <= u'Z') || (c >= u'a' && c <= u'z') || c == u'_'; };
    const auto isNameChar = [](char16_t c) {
        return (c >= u'A' && c <= u'Z') || (c >= u'a' && c <= u'z') || (c >= u'0' && c <= u'9') ||
               c == u'_' || c == u'.' || c == u'-';
    };

    size_t cursor = (!xml.empty() && xml[0] == 0xfeff) ? 1 : 0;
    // 跳过可选 <?xml ... ?> 声明
    if (cursor + 5 <= xml.size() && xml.substr(cursor, 5) == u"<?xml") {
        const size_t end = xml.find(u"?>", cursor + 5);
        require(end != std::u16string_view::npos, "SSML XML 声明未闭合");
        cursor = end + 2;
    }

    struct Context {
        std::optional<std::u16string> lang, voice, rate, interpretAs, alphabet, ph, style;
        std::optional<size_t> styleScope, paragraph, sentence;
    };
    struct Frame {
        std::u16string name;
        std::u16string tag;
        std::unordered_map<std::u16string, std::u16string> ns;
        Context ctx;
    };

    std::vector<SsmlNode> nodes;
    std::vector<Frame> stack;
    const std::unordered_map<std::u16string, std::u16string> defaultNs = {
        {u"xml", u"http://www.w3.org/XML/1998/namespace"},
        {u"mstts", u"https://www.w3.org/2001/mstts"}
    };
    size_t startPos = 0;
    bool seenRoot = false;
    bool hasLastPara = false, hasLastSent = false;
    std::optional<size_t> lastPara, lastSent;
    Context rootCtx{}, lastRootCtx{};

    const auto emit = [&](int kind, const std::u16string& text, size_t srcStart, const Context& ctx,
                          ExplicitBreakSpec brk = {}) {
        SsmlNode n{};
        n.kind = kind;
        n.start = startPos;
        n.length = text.size();
        n.sourceStart = srcStart;
        n.text = text;
        n.lang = ctx.lang;
        n.voice = ctx.voice;
        n.rate = ctx.rate;
        n.interpretAs = ctx.interpretAs;
        n.alphabet = ctx.alphabet;
        n.ph = ctx.ph;
        n.style = ctx.style;
        n.styleScope = ctx.styleScope;
        n.paragraph = ctx.paragraph;
        n.sentence = ctx.sentence;
        n.explicitBreak = brk;
        nodes.push_back(std::move(n));
        startPos += text.size();
    };

    const auto emitBoundaries = [&](const Context& ctx, size_t srcStart, bool paraOnly = false) {
        if (!hasLastPara || lastPara != ctx.paragraph) {
            emit(7, {}, srcStart, ctx);
            hasLastPara = true;
            lastPara = ctx.paragraph;
            hasLastSent = false;
        }
        if (!paraOnly && (!hasLastSent || lastSent != ctx.sentence)) {
            emit(6, {}, srcStart, ctx);
            hasLastSent = true;
            lastSent = ctx.sentence;
        }
    };

    const auto skipSpace = [&]() -> size_t {
        const size_t before = cursor;
        while (cursor < xml.size() && isXmlSpace(xml[cursor])) ++cursor;
        return cursor - before;
    };

    const auto readName = [&]() -> std::u16string {
        const size_t st = cursor;
        require(cursor < xml.size() && isNameStart(xml[cursor]), "SSML 标签或属性名无效");
        ++cursor;
        while (cursor < xml.size() && isNameChar(xml[cursor])) ++cursor;
        if (cursor < xml.size() && xml[cursor] == u':') {
            ++cursor;
            require(cursor < xml.size() && isNameStart(xml[cursor]), "SSML 限定名无效");
            ++cursor;
            while (cursor < xml.size() && isNameChar(xml[cursor])) ++cursor;
        }
        return std::u16string(xml.substr(st, cursor - st));
    };

    const auto readText = [&](std::u16string_view raw, size_t offset, bool cdata) {
        if (stack.empty()) {
            require(!cdata, "SSML 根元素外不允许 CDATA");
            for (char16_t c : raw) require(isXmlSpace(c), "SSML 根元素外须为空白");
            return;
        }
        if (!cdata) require(raw.find(u"]]>") == std::u16string_view::npos, "SSML 文本含非法 ]]>");
        std::u16string norm(raw);
        for (char16_t& c : norm) if (c == u'\r') c = u' ';
        std::u16string value = cdata ? std::move(norm) : decodeXml(norm);
        require(!(stack.back().tag == u"break" && !value.empty()), "SSML break 必须为空元素");
        if (value.empty()) return;
        const Context& ctx = stack.back().ctx;
        emitBoundaries(ctx, offset);
        int kind = 0;
        if (ctx.interpretAs.has_value() &&
            (*ctx.interpretAs == u"characters" || *ctx.interpretAs == u"spell-out" ||
             *ctx.interpretAs == u"spell" || *ctx.interpretAs == u"letters")) {
            kind = 4;
        }
        if (ctx.ph.has_value()) kind = 9;
        emit(kind, value, offset, ctx);
    };

    const auto readBreakSpec = [&](const std::unordered_map<std::u16string, std::u16string>& attrs) -> ExplicitBreakSpec {
        ExplicitBreakSpec spec{};
        auto sit = attrs.find(u"strength");
        if (sit != attrs.end()) {
            if (sit->second == u"none") spec.strength = -1;
            else if (sit->second == u"x-weak") spec.strength = -2;
            else if (sit->second == u"weak") spec.strength = -3;
            else if (sit->second == u"medium") spec.strength = -4;
            else if (sit->second == u"strong") spec.strength = -5;
            else if (sit->second == u"x-strong") spec.strength = -6;
            else throw std::runtime_error("SSML break strength 无效");
        }
        auto tit = attrs.find(u"time");
        if (tit != attrs.end()) {
            const auto& tv = tit->second;
            bool isMs = tv.size() >= 3 && tv.substr(tv.size() - 2) == u"ms";
            bool isS = !isMs && tv.size() >= 2 && tv.back() == u's';
            require(isMs || isS, "SSML break time 单位无效");
            const size_t numLen = tv.size() - (isMs ? 2 : 1);
            std::string asc(numLen, '\0');
            for (size_t i = 0; i < numLen; ++i) {
                require(tv[i] < 128, "SSML break time 非 ASCII");
                asc[i] = char(tv[i]);
            }
            char* ep = nullptr;
            const float val = std::strtof(asc.c_str(), &ep);
            require(ep == asc.c_str() + asc.size() && std::isfinite(val) && val >= 0.0f, "SSML break time 数值无效");
            const float ms = isS ? (val * 1000.0f) : val;
            spec.timeMs = std::min<uint32_t>(0xffffu, uint32_t(std::floor(ms + 0.5f)));
        }
        return spec;
    };

    while (cursor < xml.size()) {
        const size_t offset = cursor;
        if (xml[cursor] != u'<') {
            const size_t end = xml.find(u'<', cursor);
            cursor = (end == std::u16string_view::npos) ? xml.size() : end;
            readText(xml.substr(offset, cursor - offset), offset, false);
            continue;
        }
        if (cursor + 4 <= xml.size() && xml.substr(cursor, 4) == u"<!--") {
            const size_t end = xml.find(u"--", cursor + 4);
            require(end != std::u16string_view::npos && end + 2 < xml.size() && xml[end + 2] == u'>', "SSML 注释无效");
            cursor = end + 3;
            continue;
        }
        if (cursor + 9 <= xml.size() && xml.substr(cursor, 9) == u"<![CDATA[") {
            const size_t end = xml.find(u"]]>", cursor + 9);
            require(end != std::u16string_view::npos, "SSML CDATA 未闭合");
            readText(xml.substr(cursor + 9, end - (cursor + 9)), cursor + 9, true);
            cursor = end + 3;
            continue;
        }
        require(cursor + 1 < xml.size() && xml[cursor + 1] != u'!' && xml[cursor + 1] != u'?',
                "SSML 不允许 DOCTYPE/ENTITY/PI");
        if (xml[cursor + 1] == u'/') {
            cursor += 2;
            const auto name = readName();
            skipSpace();
            require(cursor < xml.size() && xml[cursor] == u'>' && !stack.empty() && stack.back().name == name,
                    "SSML 闭合标签不匹配");
            stack.pop_back();
            ++cursor;
            continue;
        }

        require(stack.size() < 32, "SSML 嵌套超过 32 层");
        require(stack.empty() || stack.back().tag != u"break", "SSML break 必须为空元素");
        ++cursor;
        const auto name = readName();
        std::unordered_map<std::u16string, std::u16string> attrs;
        while (true) {
            const size_t sep = skipSpace();
            if (cursor < xml.size() && (xml[cursor] == u'>' || (cursor + 1 < xml.size() && xml[cursor] == u'/' && xml[cursor + 1] == u'>'))) break;
            require(sep > 0, "SSML 属性缺少空白分隔");
            const auto aName = readName();
            require(!attrs.count(aName), "SSML 属性重复");
            skipSpace();
            require(cursor < xml.size() && xml[cursor] == u'=', "SSML 属性缺少等号");
            ++cursor;
            skipSpace();
            require(cursor < xml.size() && (xml[cursor] == u'"' || xml[cursor] == u'\''), "SSML 属性值缺少引号");
            const char16_t q = xml[cursor++];
            const size_t valStart = cursor;
            const size_t valEnd = xml.find(q, valStart);
            require(valEnd != std::u16string_view::npos, "SSML 属性值未闭合");
            std::u16string rawVal;
            for (size_t k = valStart; k < valEnd; ++k) {
                require(xml[k] != u'<', "SSML 属性值含未转义 <");
                if (xml[k] == u'\r' && k + 1 < valEnd && xml[k + 1] == u'\n') { rawVal.push_back(u' '); ++k; }
                else if (xml[k] == u'\r' || xml[k] == u'\n' || xml[k] == u'\t') rawVal.push_back(u' ');
                else rawVal.push_back(xml[k]);
            }
            attrs.emplace(aName, decodeXml(rawVal));
            cursor = valEnd + 1;
        }

        auto ns = stack.empty() ? defaultNs : stack.back().ns;
        for (const auto& [ak, av] : attrs) {
            if (ak == u"xmlns") ns[u""] = av;
            else if (ak.size() > 6 && ak.substr(0, 6) == u"xmlns:") ns[ak.substr(6)] = av;
        }
        const size_t colon = name.find(u':');
        const std::u16string prefix = colon == std::u16string::npos ? std::u16string{} : name.substr(0, colon);
        const std::u16string local = colon == std::u16string::npos ? name : name.substr(colon + 1);
        const auto uriIt = ns.find(prefix);
        const std::u16string uri = uriIt == ns.end() ? std::u16string{} : uriIt->second;
        std::u16string tag;
        if (uri == u"http://www.w3.org/2001/10/synthesis" || (prefix.empty() && uri.empty())) tag = local;
        if (uri == u"https://www.w3.org/2001/mstts" && local == u"express-as") tag = u"mstts:express-as";
        require(tag == u"speak" || tag == u"voice" || tag == u"p" || tag == u"s" || tag == u"break" ||
                tag == u"prosody" || tag == u"say-as" || tag == u"phoneme" || tag == u"mstts:express-as",
                "SSML 标签不受支持");
        if (stack.empty()) require(!seenRoot && tag == u"speak", "SSML 必须只有一个 speak 根元素");
        else require(tag != u"speak", "SSML 不允许嵌套 speak");

        Context ctx = stack.empty() ? rootCtx : stack.back().ctx;
        if (auto it = attrs.find(u"xml:lang"); it != attrs.end()) ctx.lang = it->second;
        if (tag == u"voice") { auto it = attrs.find(u"name"); ctx.voice = it == attrs.end() ? std::nullopt : std::optional<std::u16string>(it->second); }
        else if (tag == u"p") { ctx.paragraph = offset; ctx.sentence = std::nullopt; }
        else if (tag == u"s") { ctx.sentence = offset; }
        else if (tag == u"prosody") { if (auto it = attrs.find(u"rate"); it != attrs.end()) ctx.rate = it->second; }
        else if (tag == u"say-as") { auto it = attrs.find(u"interpret-as"); ctx.interpretAs = it == attrs.end() ? std::nullopt : std::optional<std::u16string>(it->second); }
        else if (tag == u"phoneme") {
            auto ia = attrs.find(u"alphabet"); ctx.alphabet = ia == attrs.end() ? std::nullopt : std::optional<std::u16string>(ia->second);
            auto ip = attrs.find(u"ph"); ctx.ph = ip == attrs.end() ? std::nullopt : std::optional<std::u16string>(ip->second);
        } else if (tag == u"mstts:express-as") {
            auto it = attrs.find(u"style"); ctx.style = it == attrs.end() ? std::nullopt : std::optional<std::u16string>(it->second);
            ctx.styleScope = offset;
        }
        if (stack.empty()) { seenRoot = true; lastRootCtx = ctx; }
        if (tag == u"p" || tag == u"s") emitBoundaries(ctx, offset, tag == u"p");
        if (tag == u"break") {
            emitBoundaries(ctx, offset);
            emit(1, {}, offset, ctx, readBreakSpec(attrs));
        }
        const bool selfClose = (xml[cursor] == u'/');
        cursor += selfClose ? 2 : 1;
        if (!selfClose) stack.push_back({name, tag, std::move(ns), std::move(ctx)});
    }
    require(seenRoot && stack.empty(), "SSML speak 根元素缺失或未闭合");
    if (nodes.empty()) emitBoundaries(lastRootCtx, cursor);
    return nodes;
}

} // namespace cpp_frontend
