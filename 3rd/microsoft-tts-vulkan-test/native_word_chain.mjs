/** 研究性组合普通词和白名单；调用方必须已确认其他原识别器没有命中。 */
import { clipNativeWordSpans } from './native_word_spans.mjs';

export function buildNativeWordChain(text, words, matches, { otherRecognizersInactive = false, findEntity = null, includeTags = false, includeOffsets = false, maximumEntities = 256 } = {}) {
  if (otherRecognizersInactive !== true || typeof text !== 'string' || !text.length || text.length > 4096 || !Array.isArray(matches) ||
      (findEntity !== null && typeof findEntity !== 'function') || typeof includeTags !== 'boolean' || typeof includeOffsets !== 'boolean' ||
      !Number.isInteger(maximumEntities) || maximumEntities < 1 || maximumEntities > 4096) {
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
  const append = (type, value, category, tag = 65535, start = 0) => {
    if (includeTags && (!Number.isInteger(tag) || tag < 0 || tag > 65535)) throw new Error('实体词链标签无效');
    result.push({ type, text: value, category, ...(includeTags ? { tag } : {}),
      ...(includeOffsets ? { start, length: value.length } : {}) });
  };
  const appendOrdinary = (start, end) => {
    if (start === end) return;
    for (const word of clipNativeWordSpans(words, text.length, start, end - start)) {
      append(0, text.slice(word.start, word.start + word.length), '', 65535, word.start);
    }
  };
  let entityCount = 0;
  const appendGap = (start, end) => {
    while (findEntity && start < end) {
      const entity = findEntity(text.slice(start, end));
      if (entity === null) break;
      if (!entity || !Number.isInteger(entity.start) || !Number.isInteger(entity.length) || entity.start < 0 || entity.length < 1 ||
          entity.start + entity.length > end - start || typeof entity.category !== 'string' || !entity.category) {
        throw new Error('实体识别返回无效跨度或类别');
      }
      if (includeTags && (!Number.isInteger(entity.tag) || entity.tag < 0 || entity.tag > 65535)) throw new Error('实体词链标签无效');
      if (++entityCount > maximumEntities) throw new Error('实体词链超出数量预算');
      const at = start + entity.start;
      appendOrdinary(start, at);
      append(1, text.slice(at, at + entity.length), entity.category, entity.tag, at);
      start = at + entity.length;
    }
    appendOrdinary(start, end);
  };
  previous = 0;
  for (const [start, length] of matches) {
    appendGap(previous, start);
    append(1, text.slice(start, start + length), 'WhiteListNER', 65535, start);
    previous = start + length;
  }
  appendGap(previous, text.length);
  return result;
}
