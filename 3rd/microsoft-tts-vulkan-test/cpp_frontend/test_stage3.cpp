// 纯 C++17 文本前端阶段 3 对照测试：
// 覆盖 65536 0x053e84 大写/Lu/Ll、中英文 POS（规则 + 跨语言映射 + 英文 RNN）、
// 中文多音字 RNN、87 中文 + 13 英文 CRF、CPhoneme 转换与比较、FCS 上下文发音规则（含域表）
// 以及阶段 1+2+3 全量加载 RSS 与推理耗时。

#include "fcs_rules.hpp"
#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <fstream>
#include <iostream>
#include <string>
#include <vector>

namespace {

using namespace cpp_frontend;

class BinReader {
    std::vector<uint8_t> data_;
    size_t at_ = 0;
public:
    explicit BinReader(const std::string& path) {
        std::ifstream f(path, std::ios::binary | std::ios::ate);
        require(bool(f), "无法打开阶段 3 参考文件");
        const auto sz = f.tellg();
        require(sz > 0, "阶段 3 参考文件为空");
        data_.resize(size_t(sz));
        f.seekg(0);
        require(bool(f.read(reinterpret_cast<char*>(data_.data()), sz)), "读取参考文件失败");
    }
    uint32_t u32() {
        require(at_ + 4 <= data_.size(), "参考流 u32 越界");
        uint32_t v = uint32_t(data_[at_]) | (uint32_t(data_[at_ + 1]) << 8) |
                     (uint32_t(data_[at_ + 2]) << 16) | (uint32_t(data_[at_ + 3]) << 24);
        at_ += 4;
        return v;
    }
    float f32() {
        const uint32_t b = u32();
        float v = 0;
        std::memcpy(&v, &b, 4);
        return v;
    }
    std::vector<uint8_t> blob() {
        const uint32_t len = u32();
        require(at_ + len <= data_.size(), "参考流 blob 越界");
        std::vector<uint8_t> out(data_.begin() + ptrdiff_t(at_), data_.begin() + ptrdiff_t(at_ + len));
        at_ += len;
        return out;
    }
    std::u16string str() {
        const uint32_t bytes = u32();
        require((bytes % 2) == 0 && at_ + bytes <= data_.size(), "参考流 UTF-16 越界");
        std::u16string out(bytes / 2, char16_t(0));
        for (size_t i = 0; i < out.size(); ++i) {
            out[i] = char16_t(uint16_t(data_[at_ + i * 2]) | (uint16_t(data_[at_ + i * 2 + 1]) << 8));
        }
        at_ += bytes;
        return out;
    }
    std::vector<std::u16string> strVec() {
        const uint32_t n = u32();
        std::vector<std::u16string> out;
        out.reserve(n);
        for (uint32_t i = 0; i < n; ++i) out.push_back(str());
        return out;
    }
};

double readRssMiB() {
    std::ifstream f("/proc/self/status");
    std::string line;
    while (std::getline(f, line)) {
        if (line.rfind("VmRSS:", 0) == 0) {
            long kb = 0;
            if (std::sscanf(line.c_str() + 6, "%ld", &kb) == 1) return double(kb) / 1024.0;
        }
    }
    return 0.0;
}

double readHwmMiB() {
    std::ifstream f("/proc/self/status");
    std::string line;
    while (std::getline(f, line)) {
        if (line.rfind("VmHWM:", 0) == 0) {
            long kb = 0;
            if (std::sscanf(line.c_str() + 6, "%ld", &kb) == 1) return double(kb) / 1024.0;
        }
    }
    return 0.0;
}

} // namespace

int main(int argc, char** argv) {
    if (argc < 3) {
        std::cerr << "用法: " << argv[0] << " <model_dir> <reference_bin>\n";
        return 2;
    }
    const std::string modelDir = argv[1];
    const std::string refPath = argv[2];

    const auto tLoad0 = std::chrono::steady_clock::now();
    LanguageResources zhContainer(modelDir + "/MSTTSLocZhCN.dat");
    LanguageResources enContainer(modelDir + "/MSTTSLocEnUS.dat");
    auto zhLexOpt = loadNativeLexicon(modelDir, "ZhCN");
    auto enLexOpt = loadNativeLexicon(modelDir, "EnUS");
    require(zhLexOpt.has_value() && enLexOpt.has_value(), "无法加载中英文词典");
    PosDefinitions zhPosDefs = PosDefinitions::load(zhContainer);
    PosDefinitions enPosDefs = PosDefinitions::load(enContainer);
    PosRules zhPosRules = PosRules::load(zhContainer);
    PosRules enPosRules = PosRules::load(enContainer);
    CrossPosMapping crossPos = CrossPosMapping::load(zhContainer);
    RnnModel enRnnPos = RnnModel::loadEnPos(enContainer);
    PolyphonyRnn zhPolyRnn = PolyphonyRnn::load(zhContainer);
    CrfModelSet zhCrfs = CrfModelSet::load(zhContainer);
    CrfModelSet enCrfs = CrfModelSet::load(enContainer);
    PhoneConverter zhPhoneConv = PhoneConverter::load(zhContainer);
    PhoneComparator zhPhoneComp = PhoneComparator::load(zhContainer);
    PronunciationRuleEngine fcsEngine(modelDir, zhContainer, zhPosDefs, zhPhoneConv, *zhLexOpt);
    const auto tLoad1 = std::chrono::steady_clock::now();
    const double loadMs = std::chrono::duration<double, std::milli>(tLoad1 - tLoad0).count();
    const double rssAfterLoad = readRssMiB();

    BinReader rd(refPath);
    require(rd.str() == u"CPP_FRONTEND_STAGE3_V1", "参考文件魔数不匹配");

    // 1. 全 65,536 BMP 0x053e84 大写 + Lu/Ll 对照
    const auto upperBlob = rd.blob();
    const auto caseFlags = rd.blob();
    require(upperBlob.size() == 65536 * 2 && caseFlags.size() == 65536, "大小写表尺寸无效");
    for (uint32_t c = 0; c < 65536; ++c) {
        const uint16_t expUp = uint16_t(upperBlob[c * 2]) | (uint16_t(upperBlob[c * 2 + 1]) << 8);
        const uint16_t gotUp = uint16_t(caseInsensitiveUnit(char16_t(c)));
        if (gotUp != expUp) {
            std::cerr << "0x053e84 大写不匹配 code=" << c << " got=" << gotUp << " exp=" << expUp << "\n";
            return 1;
        }
        const uint8_t f = uint8_t(isUnicodeLu(uint16_t(c))) | (uint8_t(isUnicodeLl(uint16_t(c))) << 1);
        if (f != caseFlags[c]) {
            std::cerr << "Lu/Ll 不匹配 code=" << c << " got=" << int(f) << " exp=" << int(caseFlags[c]) << "\n";
            return 1;
        }
    }

    // 2. 跨语言词性映射对照 (0..255)
    for (uint16_t code = 0; code <= 255; ++code) {
        const uint32_t expOk = rd.u32();
        const uint32_t expVal = rd.u32();
        const auto got = crossPos.convert(code);
        if (uint32_t(got.has_value()) != expOk || (expOk && *got != expVal)) {
            std::cerr << "CrossPosMapping 不匹配 code=" << code << "\n";
            return 1;
        }
    }

    // 3. 中文规则式 POS 对照
    const uint32_t zhPosCount = rd.u32();
    size_t zhPosWords = 0;
    for (uint32_t i = 0; i < zhPosCount; ++i) {
        const auto words = rd.strVec();
        std::vector<PosToken> toks;
        toks.reserve(words.size());
        for (const auto& w : words) {
            auto cands = preparePosCandidates(*zhLexOpt, w, zhPosDefs);
            toks.push_back({w, zhPosDefs.defaultTag(), 0, std::move(cands.variants), std::move(cands.candidates)});
        }
        auto tagged = tagPosTokens(std::move(toks), zhPosDefs, zhPosRules, true, false, nullptr);
        for (size_t k = 0; k < tagged.size(); ++k) {
            const uint32_t expTag = rd.u32();
            const uint32_t expKind = rd.u32();
            if (tagged[k].tag != expTag || tagged[k].kind != expKind) {
                std::cerr << "ZhCN POS 不匹配 sent=" << i << " word=" << k
                          << " got=(" << tagged[k].tag << "," << int(tagged[k].kind) << ")"
                          << " exp=(" << expTag << "," << expKind << ")\n";
                return 1;
            }
            ++zhPosWords;
        }
    }

    // 4. 英文 RNN POS 对照
    const uint32_t enPosCount = rd.u32();
    size_t enPosWords = 0;
    for (uint32_t i = 0; i < enPosCount; ++i) {
        const auto words = rd.strVec();
        std::vector<PosToken> toks;
        toks.reserve(words.size());
        for (const auto& w : words) {
            auto cands = preparePosCandidates(*enLexOpt, w, enPosDefs);
            toks.push_back({w, enPosDefs.defaultTag(), 0, std::move(cands.variants), std::move(cands.candidates)});
        }
        auto tagged = tagPosTokens(std::move(toks), enPosDefs, enPosRules, true, false, &enRnnPos);
        for (size_t k = 0; k < tagged.size(); ++k) {
            const uint32_t expTag = rd.u32();
            const uint32_t expKind = rd.u32();
            if (tagged[k].tag != expTag || tagged[k].kind != expKind) {
                std::cerr << "EnUS RNN POS 不匹配 sent=" << i << " word=" << k
                          << " got=(" << tagged[k].tag << "," << int(tagged[k].kind) << ")"
                          << " exp=(" << expTag << "," << expKind << ")\n";
                return 1;
            }
            ++enPosWords;
        }
    }

    // 5. 中文多音字 RNN 对照
    const uint32_t polyRnnCount = rd.u32();
    size_t polyRnnSymbols = 0;
    float maxRnnConfDiff = 0.0f;
    for (uint32_t i = 0; i < polyRnnCount; ++i) {
        const auto symbols = rd.strVec();
        const auto preds = zhPolyRnn.predictDetails(symbols);
        require(preds.size() == symbols.size(), "多音字 RNN 长度不匹配");
        for (size_t k = 0; k < preds.size(); ++k) {
            const auto expLabel = rd.str();
            const float expConf = rd.f32();
            const uint32_t expHasSel = rd.u32();
            const auto expSel = expHasSel ? rd.str() : std::u16string{};
            const auto gotSel = zhPolyRnn.selectCandidate(symbols[k], preds[k]);
            maxRnnConfDiff = std::max(maxRnnConfDiff, std::fabs(preds[k].confidence - expConf));
            if (preds[k].label != expLabel || std::fabs(preds[k].confidence - expConf) > 1e-6f ||
                uint32_t(gotSel.has_value()) != expHasSel || (expHasSel && *gotSel != expSel)) {
                std::cerr << "多音字 RNN 不匹配 seq=" << i << " pos=" << k << "\n";
                return 1;
            }
            ++polyRnnSymbols;
        }
    }

    // 6. 中文 CRF 对照（验证 87+13 模型计数 + 词链解码）
    require(zhCrfs.size() == 87 && enCrfs.size() == 13, "CRF 模型数量不匹配");
    const uint32_t crfCount = rd.u32();
    float maxCrfConfDiff = 0.0f;
    for (uint32_t i = 0; i < crfCount; ++i) {
        const auto words = rd.strVec();
        const uint32_t wordIdx = rd.u32();
        const auto expLabel = rd.str();
        const float expConf = rd.f32();
        const uint32_t expHasSel = rd.u32();
        const auto expSel = expHasSel ? rd.str() : std::u16string{};
        const auto* model = zhCrfs.find(words[wordIdx]);
        require(model != nullptr, "未找到测试词 CRF 模型");
        const auto pred = predictCrfWord(*model, words, wordIdx);
        const auto sel = selectCrfPronunciation(pred);
        maxCrfConfDiff = std::max(maxCrfConfDiff, std::fabs(pred.confidence - expConf));
        if (pred.label != expLabel || std::fabs(pred.confidence - expConf) > 1e-6f ||
            uint32_t(sel.has_value()) != expHasSel || (expHasSel && *sel != expSel)) {
            std::cerr << "CRF 预测不匹配 case=" << i << "\n";
            return 1;
        }
    }

    // 7. FCS 发音规则对照（含默认表、domain=address/name、空发音静音词、全部属性）
    const uint32_t fcsCaseCount = rd.u32();
    size_t fcsWordTotal = 0;
    size_t fcsRuleHits = 0;
    for (uint32_t i = 0; i < fcsCaseCount; ++i) {
        const uint32_t n = rd.u32();
        std::vector<FcsWordInput> inputs;
        inputs.reserve(n);
        for (uint32_t k = 0; k < n; ++k) {
            FcsWordInput w{};
            w.text = rd.str();
            w.tag = uint16_t(rd.u32());
            w.kind = uint8_t(rd.u32());
            w.start = rd.u32();
            w.length = rd.u32();
            const uint32_t hasAttr = rd.u32();
            if (hasAttr) w.attribute = rd.str();
            const uint32_t hasPh = rd.u32();
            if (hasPh) w.phones = rd.str();
            const uint32_t hasSrc = rd.u32();
            if (hasSrc) w.source = rd.u32();
            w.fcsFlag = rd.u32();
            inputs.push_back(std::move(w));
        }
        const auto got = fcsEngine.prepare(inputs);
        require(got.size() == n, "FCS 输出长度不匹配");
        for (uint32_t k = 0; k < n; ++k) {
            const uint32_t expHasPh = rd.u32();
            const auto expPh = expHasPh ? rd.str() : std::u16string{};
            const uint32_t expHasSrc = rd.u32();
            const uint32_t expSrc = expHasSrc ? rd.u32() : 0;
            const uint32_t expHasRule = rd.u32();
            const uint32_t expRule = expHasRule ? rd.u32() : 0;
            if (uint32_t(got[k].phones.has_value()) != expHasPh || (expHasPh && *got[k].phones != expPh) ||
                uint32_t(got[k].source.has_value()) != expHasSrc || (expHasSrc && *got[k].source != expSrc) ||
                uint32_t(got[k].ruleIndex.has_value()) != expHasRule || (expHasRule && *got[k].ruleIndex != expRule)) {
                std::cerr << "FCS 发音规则不匹配 case=" << i << " word=" << k << "\n";
                return 1;
            }
            if (got[k].ruleIndex.has_value()) ++fcsRuleHits;
            ++fcsWordTotal;
        }
    }

    require(rd.str() == u"END_STAGE3", "参考文件结束标记不匹配");

    // 8. 耗时基准（21 次中位数：中文 POS + 多音字 RNN + CRF + FCS）
    const std::vector<std::u16string> benchWords = {
        u"重重", u"困难", u"没有", u"阻挡", u"他们", u"重新", u"出发", u"，",
        u"一行", u"人", u"行走", u"在", u"银行", u"门前", u"。", u"音乐", u"让", u"大家", u"很快乐", u"。"
    };
    std::vector<double> times;
    for (int iter = 0; iter < 21; ++iter) {
        const auto t0 = std::chrono::steady_clock::now();
        std::vector<PosToken> toks;
        for (const auto& w : benchWords) {
            auto c = preparePosCandidates(*zhLexOpt, w, zhPosDefs);
            toks.push_back({w, zhPosDefs.defaultTag(), 0, std::move(c.variants), std::move(c.candidates)});
        }
        auto tagged = tagPosTokens(std::move(toks), zhPosDefs, zhPosRules, true, false, nullptr);
        std::vector<PolyphonyTokenDesc> pdescs;
        for (const auto& w : benchWords) pdescs.push_back({w, 0x804, 0});
        auto flat = flattenPolyphonyTokens(pdescs);
        (void)zhPolyRnn.predictDetails(flat.symbols);
        for (size_t k = 0; k < benchWords.size(); ++k) {
            if (const auto* cm = zhCrfs.find(benchWords[k])) (void)predictCrfWord(*cm, benchWords, k);
        }
        std::vector<FcsWordInput> fin;
        uint32_t off = 0;
        for (size_t k = 0; k < benchWords.size(); ++k) {
            auto prons = zhLexOpt->pronunciations(benchWords[k]);
            std::optional<std::u16string> ph;
            for (const auto& p : prons) {
                for (const auto& g : p.groups) {
                    if (std::find(g.begin(), g.end(), tagged[k].tag) != g.end()) { ph = p.phones; break; }
                }
                if (ph.has_value()) break;
            }
            if (!ph.has_value() && !prons.empty()) ph = prons[0].phones;
            fin.push_back({benchWords[k], tagged[k].tag, 0, off, uint32_t(benchWords[k].size()), std::nullopt, ph, 1u, 0u, false, true});
            off += uint32_t(benchWords[k].size());
        }
        (void)fcsEngine.prepare(fin);
        const auto t1 = std::chrono::steady_clock::now();
        times.push_back(std::chrono::duration<double, std::milli>(t1 - t0).count());
    }
    std::sort(times.begin(), times.end());
    const double rssAfterTest = readRssMiB();
    const double hwm = readHwmMiB();

    std::printf(
        "Stage 3 C++ parity: PASS\n"
        "  BMP 0x053e84 uppercase & Lu/Ll: 65536/65536 exact\n"
        "  CrossPosMapping: 256/256 exact (size=%zu)\n"
        "  ZhCN POS: %u sentences / %zu words exact\n"
        "  EnUS RNN POS: %u sentences / %zu words exact\n"
        "  ZhCN Polyphony RNN: %u sequences / %zu symbols exact (maxConfDiff=%.2e)\n"
        "  CRF models: 87 ZhCN + 13 EnUS loaded; %u cases exact (maxConfDiff=%.2e)\n"
        "  FCS pronunciation rules: %u cases / %zu words / %zu rule hits exact (scoped domains=%zu)\n"
        "  Load time: %.3f ms | RSS after load: %.3f MiB | RSS after test: %.3f MiB | Peak HWM: %.3f MiB\n"
        "  Bench (20-word polyphony sentence, median of 21): %.3f ms\n",
        crossPos.size(), zhPosCount, zhPosWords, enPosCount, enPosWords,
        polyRnnCount, polyRnnSymbols, double(maxRnnConfDiff),
        crfCount, double(maxCrfConfDiff),
        fcsCaseCount, fcsWordTotal, fcsRuleHits, fcsEngine.scopedCount(),
        loadMs, rssAfterLoad, rssAfterTest, hwm, times[10]);
    return 0;
}
