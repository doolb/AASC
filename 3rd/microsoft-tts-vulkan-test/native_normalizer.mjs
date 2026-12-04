/** 原实体规范化研究路径；字符集合经固定DLL的Windows CRT穷举核验。 */
import { isNativeTnSpace } from './native_tn_network.mjs';
import { recognizeTnPrefix } from './native_tn_matcher.mjs';
import { buildTnForest, renderTnForest, selectTnText } from './native_tn_builder.mjs';
const digitRanges = Object.freeze([
  [0x0030, 0x0039], [0x00b2, 0x00b3], [0x00b9, 0x00b9], [0x0660, 0x0669], [0x06f0, 0x06f9],
  [0x07c0, 0x07c9], [0x0966, 0x096f], [0x09e6, 0x09ef], [0x0a66, 0x0a6f], [0x0ae6, 0x0aef],
  [0x0b66, 0x0b6f], [0x0be6, 0x0bef], [0x0c66, 0x0c6f], [0x0ce6, 0x0cef], [0x0d66, 0x0d6f],
  [0x0de6, 0x0def], [0x0e50, 0x0e59], [0x0ed0, 0x0ed9], [0x0f20, 0x0f29], [0x1040, 0x1049],
  [0x1090, 0x1099], [0x17e0, 0x17e9], [0x1810, 0x1819], [0x1946, 0x194f], [0x19d0, 0x19d9],
  [0x1a80, 0x1a89], [0x1a90, 0x1a99], [0x1b50, 0x1b59], [0x1bb0, 0x1bb9], [0x1c40, 0x1c49],
  [0x1c50, 0x1c59], [0x2070, 0x2070], [0x2074, 0x2089], [0xa620, 0xa629], [0xa8d0, 0xa8d9],
  [0xa900, 0xa909], [0xa9d0, 0xa9d9], [0xa9f0, 0xa9f9], [0xaa50, 0xaa59], [0xabf0, 0xabf9],
  [0xff10, 0xff19]
]);

/** 按UTF16单元判断，不使用会随JS运行时Unicode版本变化的字符分类。 */
export function containsNativeNormalizerDigit(text) {
  if (typeof text !== 'string' || text.length > 65535) throw new Error('规范化数字检查输入无效');
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    let low = 0, high = digitRanges.length;
    while (low < high) {
      const middle = (low + high) >>> 1, [first, last] = digitRanges[middle];
      if (code < first) high = middle;
      else if (code > last) low = middle + 1;
      else return true;
    }
  }
  return false;
}

/** 只处理无额外属性的普通实体输入；未知规则和预算耗尽由底层明确失败。 */
export function normalizeNativeEntity(network, text, scope, { maximumTotalSteps = 400000 } = {}) {
  if (!network || typeof text !== 'string' || !text.length || text.length > 1024 || text.includes('\0') ||
      typeof scope !== 'string' || scope.length > 8192 || scope.includes('\0') ||
      !Number.isInteger(maximumTotalSteps) || maximumTotalSteps < 1 || maximumTotalSteps > 400000) {
    throw new Error('实体规范化输入或预算无效');
  }
  let steps = 0;
  const attempt = (activeScope) => {
    if (steps >= maximumTotalSteps) throw new Error('实体规范化搜索预算耗尽');
    const candidate = recognizeTnPrefix(network, text, { mode: 2, scope: activeScope, ruleMask: 1, keepForest: true,
      maximumSteps: Math.min(200000, maximumTotalSteps - steps) });
    steps += candidate.steps;
    if (!candidate.matched || !candidate.consumed) return { status: 1, words: [] };
    const output = selectTnText(renderTnForest(network, text, buildTnForest(candidate)));
    const prefix = text.slice(0, candidate.consumed), suffix = text.slice(candidate.consumed);
    let left = 0, right = prefix.length;
    while (left < right && isNativeTnSpace(prefix.charCodeAt(left))) left++;
    while (right > left && isNativeTnSpace(prefix.charCodeAt(right - 1))) right--;
    if ((output === prefix.slice(left, right) && containsNativeNormalizerDigit(output)) || containsNativeNormalizerDigit(suffix)) {
      return { status: 1, words: [] };
    }
    return { status: 0, words: [...output.split(' ').filter(Boolean), ...suffix.split(' ').filter(Boolean)] };
  };
  const first = attempt(scope);
  return first.status === 1 ? attempt('sp:default') : first;
}
