/** 对照有实际同次事件的第一提供器；第二提供器尚未独立复刻。 */
export function compareCompoundProviderLookups(candidates, lexicon) {
  if (!Array.isArray(candidates) || !lexicon || typeof lexicon.lookup !== 'function') throw new Error('复合词提供器对照输入无效');
  let checked = 0, other = 0, stems = 0, stemLex = 0, selectors = 0, survivors = 0, morphs = 0, morphOutputs = 0, applications = 0;
  for (const candidate of candidates) {
    if (!Array.isArray(candidate.lookups)) throw new Error('缺少逐提供器同次参考');
    for (let index = 0; index < candidate.lookups.length; index++) {
      const lookup = candidate.lookups[index];
      if (lookup.method === 11) {
        if (!Number.isInteger(lookup.status) || !lookup.text || [...lookup.text].some((ch) => ch.charCodeAt(0) < 1 || ch.charCodeAt(0) > 32)) throw new Error('原词形规则应用参考无效');
        applications++; continue;
      }
      if ([9,10].includes(lookup.method)) {
        if (!Number.isInteger(lookup.status) || lookup.status < 0 || lookup.status > 65535 || !lookup.text) throw new Error('原词形规则应用链无效');
        continue;
      }
      if (lookup.method === 7) {
        if (!Number.isInteger(lookup.status) || lookup.status < -2147483648 || lookup.status > 2147483647 || !/^[a-z]+$/u.test(lookup.text)) throw new Error('原词形输入参考无效');
        morphs++; continue;
      }
      if ([6,8].includes(lookup.method)) {
        if (!Number.isInteger(lookup.status) || lookup.status < 0 || lookup.status > 65535 || typeof lookup.text !== 'string' || !lookup.text || lookup.text.length > 128) throw new Error('原保留候选参考无效');
        if (lookup.method === 6) survivors++; else morphOutputs++; continue;
      }
      if (lookup.method === 4) {
        const phones = candidate.lookups[++index];
        if (!phones || phones.method !== 5 || phones.status !== lookup.status || ![0,1].includes(lookup.status) || !/^[a-z]+$/u.test(lookup.text) || lookup.text.length > 127 || typeof phones.text !== 'string' || phones.text.length > 128) throw new Error('原候选筛选参考无效');
        selectors++; continue;
      }
      if (![0, 1, 2, 3].includes(lookup.method) || !/^[a-z]+$/u.test(lookup.text) || lookup.text.length > 127) throw new Error('未覆盖的原提供器查询');
      if (lookup.method === 3) {
        if (lookup.flags !== 0x4000 || lookup.filter !== 0 || lookup.language !== 1033 || ![0, -2147200999].includes(lookup.status)) throw new Error('未覆盖的词根词典参数或状态');
        if ((lexicon.lookup(lookup.text) !== null) !== (lookup.status === 0)) throw new Error('原词根词典与独立词典不一致');
        stemLex++; continue;
      }
      const statuses = lookup.method === 2 ? [0, 1, -2147188713] : [0, -2147188713];
      if (!statuses.includes(lookup.status)) throw new Error('未覆盖的原提供器状态');
      if (lookup.method === 2) { stems++; continue; }
      if (lookup.method === 1) { other++; continue; }
      if ((lexicon.lookup(lookup.text) !== null) !== (lookup.status === 0)) throw new Error('原提供器与独立词典不一致');
      checked++;
    }
  }
  if (!checked) throw new Error('没有第一提供器同次查询');
  return { checked, other, stems, stemLex, selectors, survivors, morphs, morphOutputs, applications };
}
