/** 对照有实际同次事件的第一提供器；第二提供器尚未独立复刻。 */
export function compareCompoundProviderLookups(candidates, lexicon) {
  if (!Array.isArray(candidates) || !lexicon || typeof lexicon.lookup !== 'function') throw new Error('复合词提供器对照输入无效');
  let checked = 0, other = 0, stems = 0;
  for (const candidate of candidates) {
    if (!Array.isArray(candidate.lookups)) throw new Error('缺少逐提供器同次参考');
    for (const lookup of candidate.lookups) {
      const statuses = lookup.method === 2 ? [0, 1, -2147188713] : [0, -2147188713];
      if (![0, 1, 2].includes(lookup.method) || !statuses.includes(lookup.status) || !/^[a-z]+$/u.test(lookup.text) || lookup.text.length > 127) throw new Error('未覆盖的原提供器查询');
      if (lookup.method === 2) { stems++; continue; }
      if (lookup.method === 1) { other++; continue; }
      if ((lexicon.lookup(lookup.text) !== null) !== (lookup.status === 0)) throw new Error('原提供器与独立词典不一致');
      checked++;
    }
  }
  if (!checked) throw new Error('没有第一提供器同次查询');
  return { checked, other, stems };
}
