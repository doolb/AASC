/** SSML 请求的独立分段与原子编码；参考采集文件只供测试读取。 */
import { parseNativeSsml } from './native_ssml_parser.mjs';
import { splitNativePlainRequest } from './native_plain_request_encoder.mjs';
import { loadNativeSentenceLanguage } from './native_sentence_language.mjs';
import { loadNativeMixedContextEncoder } from './native_mixed_context_encoder.mjs';

const invalid = (reason) => new Error(`SSML ${reason}`);
const voice = 'Microsoft Xiaoxiao (Natural) - Chinese (Simplified, China)';
const namedRates = new Map([['default', 1], ['x-slow', 0.5], ['slow', 0.75], ['medium', 1], ['fast', 1.25], ['x-fast', 1.5]]);

/** 百分比带符号时相对默认语速，不带符号时表示绝对百分比；裸数表示比例。 */
export function parseNativeSsmlRate(value) {
  if (value === null || value === undefined) return 1;
  if (namedRates.has(value)) return namedRates.get(value);
  if (typeof value !== 'string' || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)%?$/u.test(value)) throw invalid('prosody rate 无效');
  const number = Number(value.replace(/%$/u, ''));
  const ratio = value.endsWith('%') ? number / 100 + Number(/^[+-]/u.test(value)) : number;
  if (!Number.isFinite(ratio) || ratio < 0.1 || ratio > 10) throw invalid('prosody rate 超出范围');
  return ratio;
}

export function createNativeSsmlRequestEncoder({ language, encoder } = {}) {
  if (!language || typeof encoder?.prepare !== 'function') throw invalid('编码器配置无效');
  return Object.freeze({ prepare(ssml) {
    const parsed = parseNativeSsml(ssml), groups = [];
    let current = [];
    const flush = () => { if (current.length) groups.push(current); current = []; };
    for (const node of parsed) {
      if (node.voice !== null && node.voice !== voice) throw invalid('音色不受支持');
      if (node.lang !== null && node.lang.toLowerCase() !== 'zh-cn') throw invalid('语言不受支持');
      if (node.kind === 9) throw invalid('phoneme 尚未覆盖');
      parseNativeSsmlRate(node.rate);
      if (node.kind === 6 || node.kind === 7) { flush(); continue; }
      current.push(node);
    }
    flush();
    const segments = [], nonemptyGroups = groups.filter(group => group.some(node => node.text?.trim()));
    for (const [groupIndex, group] of nonemptyGroups.entries()) {
      const base = group[0].start, text = group.map(node => node.text ?? '').join('');
      if (!text.trim()) continue;
      for (const range of splitNativePlainRequest(text, language)) {
        if (!range.text.trim()) continue;
        const nodes = [];
        for (const node of group) {
          const start = node.start - base;
          if (node.kind === 1) {
            // 边界上的停顿属于前段；句首停顿只在第一段归属，避免重复。
            if ((start > range.start || range.start === 0 && start === 0) && start <= range.end) nodes.push({ ...node, start: start - range.start });
            continue;
          }
          const left = Math.max(start, range.start), right = Math.min(start + node.length, range.end);
          if (left < right) nodes.push({ ...node, text: node.text.slice(left - start, right - start), start: left - range.start, length: right - left });
        }
        const result = encoder.prepare(range.text, { ssmlContext: { nodes, followingBoundary: groupIndex + 1 < nonemptyGroups.length && range.end === text.length } });
        if (!Array.isArray(result?.ids) || !result.ids.length || result.ids.length > 4096 || result.ids.some(id => !Number.isInteger(id) || id < 0 || id >= 192) ||
            !Array.isArray(result.speedRatios) || result.speedRatios.length !== result.ids.length || result.speedRatios.some(value => value !== 1)) throw invalid('编码器输出无效');
        segments.push(Object.freeze({ ...result, ...range, start: base + range.start, end: base + range.end,
          silences: result.silences ?? Object.freeze([]),
          rateRatio: parseNativeSsmlRate(nodes.find(node => node.length && node.text.trim())?.rate),
          rates: Object.freeze(nodes.filter(node => node.length).map(node => Object.freeze({ start: node.start, length: node.length, ratio: parseNativeSsmlRate(node.rate) }))) }));
        if (segments.length > 256) throw invalid('段数超过 256');
      }
    }
    if (!segments.length || segments.reduce((sum, segment) => sum + segment.ids.length, 0) > 16384) throw invalid('无可朗读内容或音素超限');
    // 原 Wine 的 prosody-rate 参考也是 unitSpeed。rate 保存在元数据中，不能写入声学速度张量。
    return Object.freeze({ segments: Object.freeze(segments), unitSpeed: true });
  } });
}

export function loadNativeSsmlRequestEncoder(directory) {
  return createNativeSsmlRequestEncoder({ language: loadNativeSentenceLanguage(directory), encoder: loadNativeMixedContextEncoder(directory) });
}
