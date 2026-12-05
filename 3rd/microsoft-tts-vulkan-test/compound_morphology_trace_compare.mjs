/** 验证同次原调用链；完整词形独立实现仍需另行验收。 */
export function compareCompoundMorphologyTrace(candidates) {
  if (!Array.isArray(candidates)) throw new Error('原词形调用参考无效');
  let calls = 0, successes = 0, outputs = 0;
  for (const candidate of candidates) {
    if (!Array.isArray(candidate.lookups)) throw new Error('缺少原词形调用参考');
    const providers = candidate.lookups.filter((event) => event.method === 1), morphs = []; let current = null;
    for (const event of candidate.lookups) {
      if (event.method === 7) { current = { ...event, outputs: [] }; morphs.push(current); }
      if (event.method === 8) {
        if (!current || !Number.isInteger(event.status) || event.status < 0 || event.status > 65535 || !event.text) throw new Error('原词形输出链不完整');
        current.outputs.push(event);
      }
    }
    if (providers.length !== morphs.length) throw new Error('原词形调用数量不一致');
    for (let index = 0; index < morphs.length; index++) {
      const morph = morphs[index], provider = providers[index];
      if (morph.text !== provider.text || morph.text !== candidate.text ||
          (morph.status < 0 ? morph.status !== provider.status : provider.status < 0) ||
          (morph.status >= 0) !== Boolean(morph.outputs.length)) throw new Error('原词形输入、返回或输出不一致');
      calls++; successes += Number(morph.status >= 0); outputs += morph.outputs.length;
    }
  }
  if (!calls) throw new Error('没有原词形调用');
  return { calls, successes, outputs };
}
