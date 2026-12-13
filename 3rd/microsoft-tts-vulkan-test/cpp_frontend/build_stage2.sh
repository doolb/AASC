#!/usr/bin/env bash
# 阶段 2 可复现对照：Node 仅生成本机临时预期值，C++ 库和测试零第三方依赖。
set -euo pipefail
source_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
project_dir="$(cd -- "$source_dir/.." && pwd)"
model_dir="${STAGE2_MODEL_DIR:-$project_dir/../tts-server/models/extracted}"
cache_dir="$project_dir/.cache"
mkdir -p -- "$cache_dir"

"${CXX:-g++}" -std=c++17 -O3 -Wall -Wextra -Wpedantic "$source_dir/test_stage2.cpp" -o "$cache_dir/cpp_frontend_stage2_test"
if [[ "${1:-}" == "--compile-only" ]]; then exit 0; fi

node --input-type=module - "$project_dir" "$model_dir" "$cache_dir/cpp_frontend_stage2_reference.bin" <<'NODE'
import fs from 'node:fs';
import {pathToFileURL} from 'node:url';
const [project, models, destination] = process.argv.slice(2);
const mod = async (name) => import(pathToFileURL(`${project}/${name}.mjs`).href);

const sLang = await mod('native_sentence_language');
const sProd = await mod('native_sentence_producer');
const sChar = await mod('native_sentence_character');
const sSpace = await mod('native_sentence_space');
const tnNet = await mod('native_tn_network');
const tnMatch = await mod('native_tn_matcher');
const tnBuild = await mod('native_tn_builder');
const neBnd = await mod('native_ne_boundary');
const tone = await mod('chinese_tone');
const postPipe = await mod('native_post_pipeline');
const normOrig = await mod('native_normalized_origins');
const spanMerge = await mod('native_span_merge');

const fd = fs.openSync(destination, 'w');
const write = (bytes) => { let at = 0; while (at < bytes.length) at += fs.writeSync(fd, bytes, at, bytes.length - at); };
const u32 = (v) => { const b = Buffer.allocUnsafe(4); b.writeUInt32LE(v >>> 0); write(b); };
const blob = (b) => { u32(b.length); write(b); };
const str = (v) => blob(Buffer.from(v, 'utf16le'));
const strVec = (arr) => { u32(arr.length); for (const v of arr) str(v); };

try {
  str('CPP_FRONTEND_STAGE2_V1');

  // 1. 65536 BMP 字符表
  const charBits = Buffer.allocUnsafe(65536);
  const flagsBlob = Buffer.allocUnsafe(65536);
  for (let c = 0; c < 65536; c++) {
    charBits[c] = sChar.nativeSentenceCharacter(c);
    flagsBlob[c] =
      (sSpace.isNativeSentenceSpace(c) ? 1 : 0) |
      (sChar.isNativeSentenceCrtDigit(c) ? 2 : 0) |
      (sChar.isNativeSentenceCrtSpace(c) ? 4 : 0) |
      (tnNet.isNativeTnAlpha(c) ? 8 : 0) |
      (neBnd.isNativeNeEastAsian(c) ? 16 : 0) |
      (neBnd.isNativeNePunctuation(c) ? 32 : 0) |
      (tone.isNativeCasedCharacter(String.fromCharCode(c)) ? 64 : 0) |
      (tnNet.isNativeTnSpace(c) ? 128 : 0);
  }
  blob(charBits);
  blob(flagsBlob);

  // 2. 0d7d40 句子切分器对照样本
  const lang = sLang.loadNativeSentenceLanguage(models);
  const longText = '今天我们来到美丽的城市参观博物馆学习科学知识随后走进公园欣赏鲜花讨论人工智能语言模型和语音合成技术如何帮助人们更好地沟通交流以及未来的生活方式'.repeat(4).slice(0, 148);
  const sentInputs = [
    '今天天气很好，欢迎来到这里。',
    '他说：“今天下雨，明天天晴；欢迎！再见。”(hello, world) today.',
    'Dr. Smith bought 12 apples for $3.50. Then U.S.A. and U.K. joined the U.N.!',
    '第一行内容：\n第二行内容；\r\n第三行内容！\n\n第四行。',
    '1. 第一条（重点）\n2. 第二条……真的吗？！\n3. 第三条：测试结束。',
    'I can\'t believe John\'s iPhone is ready. Visit https://example.com or email test@example.com.',
    '我读了《三体》这本书，【重点】是（黑暗森林）——非常精彩！',
    '请于2026-12-07 09:30拨打400-800-1234，订单号NO.2026001，折扣3/4（约75%）。',
    '你好😀世界，测试一下！我叫张𠮷，你好！',
    '   前导空格   中间  多个空格   ',
    'A. B. C. Mr. Wang said: "Wait... really?!" Yes! :)',
    'On Dec. 7th, 2026, Mr. O\'Connor\'s state-of-the-art AI/ML system ran at 99.9% uptime (v2.1.0-beta).',
    longText,
    '天地玄黄宇宙洪荒日月盈昃辰宿列张寒来暑往秋收冬藏闰余成岁律吕调阳'.repeat(25)
  ];
  u32(sentInputs.length);
  for (const input of sentInputs) {
    str(input);
    const prod = sProd.createNativePlainSentenceProducer(input, lang);
    const segs = [];
    for (let k = 0; k < 4096; k++) {
      const seg = prod.next();
      if (seg.status !== 0) break;
      segs.push(seg);
    }
    u32(segs.length);
    for (const seg of segs) {
      str(seg.text);
      u32(seg.start);
      u32(seg.end);
      u32(seg.after.breakFlag);
    }
  }

  // 3. TN 直接对照（ZhCN + EnUS）
  const zhTn = tnNet.loadNativeTnNetwork(models, 'ZhCN');
  const enTn = tnNet.loadNativeTnNetwork(models, 'EnUS');
  const tnCases = [
    [0, '2026年12月9日', 'sp:default'],
    [0, '36.5℃', 'sp:default'],
    [0, '￥100', 'sp:default'],
    [0, '400-800-1234', 'sp:telephone'],
    [0, '2026-12-07 09:30', 'sp:default'],
    [0, '-12.5%~+8.3%', 'sp:default'],
    [0, '3/4', 'sp:default'],
    [0, '75%', 'sp:default'],
    [0, '192.168.1.100', 'sp:default'],
    [0, '13800138000', 'sp:telephone'],
    [0, '2560×1440@144Hz', 'sp:default'],
    [0, 'v2.1.0-beta', 'sp:default'],
    [1, '$3.50', 'sp:default'],
    [1, '12', 'sp:default'],
    [1, '99.9%', 'sp:default'],
    [1, 'Dec. 7th, 2026', 'sp:default'],
    [1, '2026-12-09', 'sp:default']
  ];
  u32(tnCases.length);
  for (const [isEn, input, scope] of tnCases) {
    u32(isEn);
    str(input);
    str(scope);
    const net = isEn ? enTn : zhTn;
    const rec = tnMatch.recognizeTnPrefix(net, input, { mode: 2, scope, ruleMask: 1, keepForest: true });
    u32(rec.matched ? 1 : 0);
    u32(rec.consumed);
    const outText = rec.matched ? tnBuild.selectTnText(tnBuild.renderTnForest(net, input, tnBuild.buildTnForest(rec, true))) : '';
    str(outText);
  }

  // 4. 完整 PostPipeline + NormalizedOriginWord 对照
  const pipeline = postPipe.loadNativePostPipeline(models, { otherRecognizersInactive: true });
  const pipeInputs = [
    '今天天气很好，欢迎来到这里。',
    '今天温度是36.5℃，价格￥100，大约3~5天。',
    '请于2026-12-07 09:30拨打400-800-1234，订单号NO.2026001，折扣3/4（约75%）。',
    '增速-12.5%~+8.3%，同比上涨20%，占比3:2。',
    'On Dec. 7th, 2026, Mr. O\'Connor\'s AI/ML system ran at 99.9% uptime (v2.1.0-beta).',
    '访问 https://example.com 或发送邮件至 test@example.com 联系我们。',
    '服务器地址 192.168.1.100，端口 8080，分辨率 2560×1440@144Hz。',
    '北京市朝阳区建国路88号院3号楼2单元501室，收件人张三。',
    '你好😀世界，测试一下！',
    '我叫张𠮷，你好！',
    '迈克尔·杰克逊和A&B公司，2+3=5，价格€20或£15。',
    '面积10m²，计算2×3÷6，第Ⅱ章和α测试。',
    'Dr. Smith bought 12 apples for $3.50.',
    'U.S.A. and U.K. joined the U.N.',
    '中华人民共和国成立于1949年10月1日。',
    '重重困难没有阻挡他们重新出发，一行人行走在银行门前。',
    '一个人两个人三个人，五十五个五百五十五。',
    longText
  ];
  u32(pipeInputs.length);
  for (const input of pipeInputs) {
    str(input);
    const res = pipeline.prepareProsody(input, { base: 0, normalizerAttributesAbsent: true });
    const origins = normOrig.projectNativeNormalizedOrigins(res);
    u32(res.replacements);
    strVec(res.prosodyWords);
    u32(origins.length);
    for (const o of origins) {
      str(o.text);
      u32(o.attribute !== null ? 1 : 0);
      if (o.attribute !== null) str(o.attribute);
      u32(o.tag);
      u32(o.start);
      u32(o.length);
      u32(o.normalizedOrigin ? 1 : 0);
      u32(o.normalizedContinues ? 1 : 0);
      u32(o.inlineBreakMs ?? 0);
    }
  }

  // 5. mergeSpans 对照（含重叠、空列表、uint32 回绕）
  const mergeCases = [
    [[{start:0,length:3,tag:1},{start:5,length:4,tag:2}], [{start:2,length:4,tag:3}]],
    [[{start:0xfffffff0,length:20,tag:1}], [{start:2,length:3,tag:2}]],
    [[{start:10,length:5,tag:1}], []],
    [[], [{start:4,length:2,tag:9},{start:1,length:3,tag:8},{start:2,length:4,tag:7}]]
  ];
  u32(mergeCases.length);
  const writeSpans = (arr) => { u32(arr.length); for (const s of arr) { u32(s.start); u32(s.length); u32(s.tag); } };
  for (const [a, b] of mergeCases) {
    writeSpans(a);
    writeSpans(b);
    writeSpans(spanMerge.mergeNativeSpans(a, b));
  }

  str(longText);
  str('END_STAGE2');
  console.log(`JS oracle generated: sentences=${sentInputs.length}, tn=${tnCases.length}, pipeline=${pipeInputs.length}, merge=${mergeCases.length}`);
} finally {
  fs.closeSync(fd);
}
NODE

"$cache_dir/cpp_frontend_stage2_test" "$model_dir" "$cache_dir/cpp_frontend_stage2_reference.bin"

# ASan + UBSan 回归
"${CXX:-g++}" -std=c++17 -O1 -g -fsanitize=address,undefined -fno-omit-frame-pointer -Wall -Wextra -Wpedantic \
  "$source_dir/test_stage2.cpp" -o "$cache_dir/cpp_frontend_stage2_asan"
"$cache_dir/cpp_frontend_stage2_asan" "$model_dir" "$cache_dir/cpp_frontend_stage2_reference.bin" >/dev/null
rm -f "$cache_dir/cpp_frontend_stage2_asan"
printf '%s\n' 'ASan/UBSan check: PASS'

# Android ARM64 (API 24) NDK 交叉编译验证
ndk_dir="${ANDROID_NDK_HOME:-${ANDROID_NDK_ROOT:-}}"
if [[ -z "$ndk_dir" && -d /opt/android-sdk/ndk ]]; then
  ndk_dir="$(find /opt/android-sdk/ndk -mindepth 1 -maxdepth 1 -type d | sort -V | tail -n 1)"
fi
arm_cxx="${STAGE2_ARM64_CXX:-${ndk_dir:+$ndk_dir/toolchains/llvm/prebuilt/linux-x86_64/bin/aarch64-linux-android24-clang++}}"
if [[ -n "$arm_cxx" && -x "$arm_cxx" ]]; then
  arm_output="$(mktemp /tmp/cpp_frontend_stage2_arm64.XXXXXX)"
  trap 'if [[ -f "$arm_output" ]]; then unlink -- "$arm_output"; fi' EXIT
  "$arm_cxx" -std=c++17 -O3 -Wall -Wextra -Wpedantic "$source_dir/test_stage2.cpp" -o "$arm_output"
  file "$arm_output"
  printf '%s\n' 'ARM64 cross-compile: PASS (linked, temporary output removed on exit)'
else
  printf '%s\n' 'ARM64 cross-compile: SKIP (NDK compiler not found; set STAGE2_ARM64_CXX)'
fi
