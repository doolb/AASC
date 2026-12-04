/** 研究性组合普通词和白名单；调用方必须已确认其他原识别器没有命中。 */
import { clipNativeWordSpans } from './native_word_spans.mjs';

export function buildNativeWordChain(text, words, matches, { otherRecognizersInactive = false } = {}) {
  if (otherRecognizersInactive !== true || typeof text !== 'string' || !text.length || text.length > 4096 || !Array.isArray(matches)) {
    throw new Error('词链研究输入无效或未确认其他识别器状态');
  }
  // 在组合前校验完整普通词列表，避免白名单覆盖了错误输入而漏检。
  clipNativeWordSpans(words, text.length, 0, text.length);
  let previous = 0;
  for (const item of matches) {
    if (!Array.isArray(item) || item.length !== 2 || !Number.isInteger(item[0]) || !Number.isInteger(item[1]) ||
        item[0] < previous || item[1] < 1 || item[0] + item[1] > text.length) throw new Error('白名单跨度无效或重叠');
    previous = item[0] + item[1];
  }
  const result = [];
  const appendOrdinary = (start, end) => {
    if (start === end) return;
    for (const word of clipNativeWordSpans(words, text.length, start, end - start)) {
      result.push({ type: 0, text: text.slice(word.start, word.start + word.length), category: '' });
    }
  };
  previous = 0;
  for (const [start, length] of matches) {
    appendOrdinary(previous, start);
    result.push({ type: 1, text: text.slice(start, start + length), category: 'WhiteListNER' });
    previous = start + length;
  }
  appendOrdinary(previous, text.length);
  return result;
}
