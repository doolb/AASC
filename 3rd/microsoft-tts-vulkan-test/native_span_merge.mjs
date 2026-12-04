/** 原 15d718 的候选跨度合并原语；这里不推断词对象类型或上下文。 */
export function mergeNativeSpans(existing, incoming, { maximumSpans = 4096, maximumComparisons = 2000000 } = {}) {
  if (!Array.isArray(existing) || !Array.isArray(incoming) || !Number.isSafeInteger(maximumSpans) || maximumSpans < 0 ||
      !Number.isSafeInteger(maximumComparisons) || maximumComparisons < 1 || existing.length + incoming.length > maximumSpans) {
    throw new Error('跨度列表或合并预算无效');
  }
  const valid = (value) => Number.isInteger(value) && value >= 0 && value <= 0xffffffff;
  for (const span of [...existing, ...incoming]) {
    if (!span || !valid(span.start) || !valid(span.length)) throw new Error('跨度的起点或长度无效');
  }
  const combined = existing.slice();
  if (!incoming.length) return combined;
  let comparisons = 0;
  for (const candidate of incoming) {
    let index = 0;
    while (index < combined.length) {
      if (++comparisons > maximumComparisons) throw new Error('跨度合并预算耗尽');
      const span = combined[index];
      if (((span.start + span.length) >>> 0) > candidate.start) break;
      index++;
    }
    combined.splice(index, 0, candidate);
  }
  const result = [];
  let end = 0;
  for (const span of combined) {
    if (span.start < end) continue;
    result.push(span);
    end = (span.start + span.length) >>> 0;
  }
  return result;
}
