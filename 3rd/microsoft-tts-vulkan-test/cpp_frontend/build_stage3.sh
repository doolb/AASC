#!/usr/bin/env bash
# 阶段 3 可复现对照：Node 仅生成本机临时预期值，C++ 库和测试零第三方依赖。
set -euo pipefail
source_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
project_dir="$(cd -- "$source_dir/.." && pwd)"
model_dir="${STAGE3_MODEL_DIR:-$project_dir/../tts-server/models/extracted}"
cache_dir="$project_dir/.cache"
mkdir -p -- "$cache_dir"

"${CXX:-g++}" -std=c++17 -O3 -Wall -Wextra -Wpedantic "$source_dir/test_stage3.cpp" -o "$cache_dir/cpp_frontend_stage3_test"
if [[ "${1:-}" == "--compile-only" ]]; then exit 0; fi

node --input-type=module - "$project_dir" "$model_dir" "$cache_dir/cpp_frontend_stage3_reference.bin" <<'NODE'
import fs from 'node:fs';
import {pathToFileURL} from 'node:url';
const [project, models, destination] = process.argv.slice(2);
const mod = async (name) => import(pathToFileURL(`${project}/${name}.mjs`).href);

const lexMod = await mod('native_lexicon');
const posDef = await mod('native_pos_definitions');
const posRules = await mod('native_pos_rules');
const crossPos = await mod('native_cross_pos_mapping');
const rnnPos = await mod('native_rnn_pos');
const polyRnn = await mod('native_polyphony_rnn');
const crfMod = await mod('native_crf');
const crfDec = await mod('native_crf_decode');
const caseMod = await mod('native_case');
const phoneConv = await mod('native_phone_converter');
const fcsRules = await mod('native_pronunciation_rules');

const fd = fs.openSync(destination, 'w');
const write = (bytes) => { let at = 0; while (at < bytes.length) at += fs.writeSync(fd, bytes, at, bytes.length - at); };
const u32 = (v) => { const b = Buffer.allocUnsafe(4); b.writeUInt32LE(v >>> 0); write(b); };
const f32 = (v) => { const b = Buffer.allocUnsafe(4); b.writeFloatLE(Math.fround(v)); write(b); };
const blob = (b) => { u32(b.length); write(b); };
const str = (v) => blob(Buffer.from(v, 'utf16le'));
const strVec = (arr) => { u32(arr.length); for (const v of arr) str(v); };

try {
  str('CPP_FRONTEND_STAGE3_V1');

  // 1. 65536 BMP 0x053e84 大写 + Lu/Ll
  const upperBlob = Buffer.allocUnsafe(65536 * 2);
  const caseFlags = Buffer.allocUnsafe(65536);
  for (let c = 0; c < 65536; c++) {
    const ch = String.fromCharCode(c);
    const up = c === 0 ? 0 : caseMod.nativeCaseInsensitiveText(ch).charCodeAt(0);
    upperBlob.writeUInt16LE(up, c * 2);
    caseFlags[c] = (/^\p{Lu}$/u.test(ch) ? 1 : 0) | (/^\p{Ll}$/u.test(ch) ? 2 : 0);
  }
  blob(upperBlob);
  blob(caseFlags);

  // 2. 跨语言词性映射 (0..255)
  const cross = crossPos.loadNativeCrossPosMapping(models);
  for (let code = 0; code <= 255; code++) {
    const r = cross.convert(code);
    u32(r.status === 0 ? 1 : 0);
    u32(r.status === 0 ? r.value : 0);
  }

  // 3. 中文规则式 POS
  const zhLex = lexMod.loadNativeLexicon(models, 'ZhCN');
  const enLex = lexMod.loadNativeLexicon(models, 'EnUS');
  const zhDefs = posDef.loadNativePosDefinitions(models, 'ZhCN');
  const enDefs = posDef.loadNativePosDefinitions(models, 'EnUS');
  const zhRules = posRules.loadNativePosRules(models, 'ZhCN');
  const enRules = posRules.loadNativePosRules(models, 'EnUS');
  const enRnn = rnnPos.loadNativeRnnPos(models);

  const zhSents = [
    ['今天', '天气', '很好', '，', '欢迎', '来到', '这里', '。'],
    ['重庆', '银行', '行长', '在', '重庆', '长大', '。'],
    ['重重', '困难', '没有', '阻挡', '他们', '重新', '出发', '。'],
    ['音乐', '让', '大家', '觉得', '很', '快乐', '。'],
    ['我', '在', '朝阳区', '看', '朝阳', '升起', '。'],
    ['他', '还', '没有', '归还', '借来', '的', '书', '。'],
    ['这', '是', '一个', '未登录测试词', '和', '地地道道', '的', '好', '办法', '。']
  ];
  u32(zhSents.length);
  for (const words of zhSents) {
    strVec(words);
    const toks = words.map((word) => ({ word, tag: zhDefs.defaultTag, kind: 0, ...posDef.prepareNativePosCandidates(zhLex, word, zhDefs) }));
    const tagged = posDef.tagNativePosTokens(toks, zhDefs, zhRules);
    for (const t of tagged) { u32(t.tag); u32(t.kind); }
  }

  // 4. 英文 RNN POS
  const enSents = [
    ['I', 'read', 'the', 'book', 'yesterday', 'and', 'will', 'read', 'it', 'again', '.'],
    ['The', 'lead', 'singer', 'will', 'lead', 'the', 'band', 'with', 'a', 'lead', 'pipe', '.'],
    ['They', 'refuse', 'to', 'collect', 'the', 'refuse', 'on', 'Monday', '.'],
    ['Dr.', 'Smith', 'bought', 'twelve', 'apples', 'for', 'three', 'dollars', '.'],
    ['The', 'wind', 'was', 'too', 'strong', 'to', 'wind', 'the', 'sail', '.']
  ];
  u32(enSents.length);
  for (const words of enSents) {
    strVec(words);
    const toks = words.map((word) => ({ word, tag: enDefs.defaultTag, kind: 0, ...posDef.prepareNativePosCandidates(enLex, word, enDefs) }));
    const tagged = posDef.tagNativePosTokens(toks, enDefs, enRules, { rnnModel: enRnn });
    for (const t of tagged) { u32(t.tag); u32(t.kind); }
  }

  // 5. 中文多音字 RNN
  const zhPoly = polyRnn.loadNativePolyphonyRnn(models);
  const polySeqs = [
    ['重', '庆', '银', '行', '行', '长', '在', '重', '庆', '长', '大'],
    ['他', '还', '没', '有', '还', '钱', '给', '我'],
    ['音', '乐', '会', '让', '大', '家', '很', '快', '乐'],
    ['一', '行', '人', '行', '走', '在', '人', '行', '道', '上'],
    ['我', '们', '要', '重', '新', '审', '视', '重', '要', '的', '问', '题']
  ];
  u32(polySeqs.length);
  for (const seq of polySeqs) {
    strVec(seq);
    const details = zhPoly.predictDetails(seq);
    for (let k = 0; k < seq.length; k++) {
      str(details[k].label);
      f32(details[k].confidence);
      const sel = polyRnn.selectNativePolyphonyCandidate(zhPoly.thresholds, seq[k], details[k]);
      u32(sel !== null ? 1 : 0);
      if (sel !== null) str(sel);
    }
  }

  // 6. 中文 CRF 解码对照（覆盖多个真实多音字）
  const zhCrfs = crfMod.loadNativeCrfModels(models, 'ZhCN');
  const crfCases = [];
  const candSents = [
    ['他', '还', '没有', '归还', '书'],
    ['我们', '要', '重', '新', '考虑', '重', '点'],
    ['行', '走', '在', '银', '行', '门口'],
    ['音', '乐', '很', '快', '乐'],
    ['朝', '阳', '升起', '，', '朝', '着', '太阳', '走'],
    ['长', '大', '后', '走过', '长', '长', '的', '路'],
    ['地', '道', '的', '菜', '慢慢', '地', '吃'],
    ['得', '到', '了', '好', '成绩', '，', '跑', '得', '很', '快']
  ];
  for (const words of candSents) {
    for (let idx = 0; idx < words.length; idx++) {
      if (zhCrfs.has(words[idx])) crfCases.push([words, idx]);
    }
  }
  u32(crfCases.length);
  for (const [words, idx] of crfCases) {
    strVec(words);
    u32(idx);
    const pred = crfDec.predictNativeCrfWord(zhCrfs.get(words[idx]), words, idx);
    str(pred.label);
    f32(pred.confidence);
    const sel = crfDec.selectNativeCrfPronunciation(pred);
    u32(sel !== null ? 1 : 0);
    if (sel !== null) str(sel);
  }

  // 7. FCS 发音规则对照（默认表 + address/name 域表 + 空发音静音词）
  const zhConv = phoneConv.loadNativePhoneConverter(models, 'ZhCN');
  const fcsTable = fcsRules.loadNativePronunciationRules(models);
  const fcsEngine = fcsRules.createNativePronunciationRuleEngine({ table: fcsTable, definitions: zhDefs, converter: zhConv });

  const makeCase = (items) => {
    const tagged = items.map((it) => {
      const prons = zhLex.pronunciations(it.text);
      const phones = lexMod.selectNativePronunciation(prons, it.tag) ?? (prons[0]?.phones ?? null);
      return { word: it.text, tag: it.tag, phones, source: phones ? 1 : null };
    });
    let off = 0;
    const words = items.map((it) => {
      const w = { text: it.text, tag: it.tag, kind: it.kind ?? 0, language: 2052, normalSkip: 0, sourceSpanNodes: 0,
        start: off, length: it.text.length, attribute: it.attribute ?? null, fcsFlag: it.fcsFlag ?? 0 };
      off += it.text.length;
      return w;
    });
    return { words, tagged };
  };

  const tagSentence = (wordTexts, attrs = {}) => {
    const toks = wordTexts.map((word) => ({ word, tag: zhDefs.defaultTag, kind: 0, ...posDef.prepareNativePosCandidates(zhLex, word, zhDefs) }));
    const tagged = posDef.tagNativePosTokens(toks, zhDefs, zhRules);
    return makeCase(tagged.map((t, i) => ({ text: t.word, tag: t.tag, attribute: attrs[i] ?? null })));
  };

  const fcsCases = [
    tagSentence(['的', '确', '是', '我', '的', '书']),
    tagSentence(['增速', '#负数标识#', '十二', '点', '五', '百分之'], { 1: 'sp:default' }),
    tagSentence(['北京市', '朝阳区', '建国路', '八十八', '号院'], { 0: 'sp:address', 1: 'sp:address', 2: 'sp:address', 3: 'sp:address', 4: 'sp:address' }),
    tagSentence(['单', '田芳', '和', '解', '先生', '来', '了'], { 0: 'sp:name', 3: 'sp:name' }),
    tagSentence(['A', '和', 'B', '公司', '，', '一个', '人', '走', '了'])
  ];
  u32(fcsCases.length);
  for (const c of fcsCases) {
    u32(c.words.length);
    for (let k = 0; k < c.words.length; k++) {
      const w = c.words[k], t = c.tagged[k];
      str(w.text);
      u32(w.tag);
      u32(w.kind);
      u32(w.start);
      u32(w.length);
      u32(w.attribute !== null ? 1 : 0);
      if (w.attribute !== null) str(w.attribute);
      u32(t.phones !== null ? 1 : 0);
      if (t.phones !== null) str(t.phones);
      u32(t.source !== null ? 1 : 0);
      if (t.source !== null) u32(t.source);
      u32(w.fcsFlag);
    }
    const out = fcsEngine.prepare(c.words, c.tagged);
    for (const o of out) {
      u32(o.phones !== null ? 1 : 0);
      if (o.phones !== null) str(o.phones);
      u32(o.source !== null ? 1 : 0);
      if (o.source !== null) u32(o.source);
      u32(o.ruleIndex !== null ? 1 : 0);
      if (o.ruleIndex !== null) u32(o.ruleIndex);
    }
  }

  str('END_STAGE3');
  console.log(`JS oracle generated: zhPos=${zhSents.length}, enPos=${enSents.length}, polyRnn=${polySeqs.length}, crf=${crfCases.length}, fcs=${fcsCases.length}`);
} finally {
  fs.closeSync(fd);
}
NODE

"$cache_dir/cpp_frontend_stage3_test" "$model_dir" "$cache_dir/cpp_frontend_stage3_reference.bin"

# ASan + UBSan 回归
"${CXX:-g++}" -std=c++17 -O1 -g -fsanitize=address,undefined -fno-omit-frame-pointer -Wall -Wextra -Wpedantic \
  "$source_dir/test_stage3.cpp" -o "$cache_dir/cpp_frontend_stage3_asan"
"$cache_dir/cpp_frontend_stage3_asan" "$model_dir" "$cache_dir/cpp_frontend_stage3_reference.bin" >/dev/null
rm -f "$cache_dir/cpp_frontend_stage3_asan"
printf '%s\n' 'ASan/UBSan check: PASS'

# Android ARM64 (API 24) NDK 交叉编译验证
ndk_dir="${ANDROID_NDK_HOME:-${ANDROID_NDK_ROOT:-}}"
if [[ -z "$ndk_dir" && -d /opt/android-sdk/ndk ]]; then
  ndk_dir="$(find /opt/android-sdk/ndk -mindepth 1 -maxdepth 1 -type d | sort -V | tail -n 1)"
fi
arm_cxx="${STAGE3_ARM64_CXX:-${ndk_dir:+$ndk_dir/toolchains/llvm/prebuilt/linux-x86_64/bin/aarch64-linux-android24-clang++}}"
if [[ -n "$arm_cxx" && -x "$arm_cxx" ]]; then
  arm_output="$(mktemp /tmp/cpp_frontend_stage3_arm64.XXXXXX)"
  trap 'if [[ -f "$arm_output" ]]; then unlink -- "$arm_output"; fi' EXIT
  "$arm_cxx" -std=c++17 -O3 -Wall -Wextra -Wpedantic "$source_dir/test_stage3.cpp" -o "$arm_output"
  file "$arm_output"
  printf '%s\n' 'ARM64 cross-compile: PASS (linked, temporary output removed on exit)'
else
  printf '%s\n' 'ARM64 cross-compile: SKIP (NDK compiler not found; set STAGE3_ARM64_CXX)'
fi
