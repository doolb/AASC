/** 原 1f4254/1f4888 的受限规则应用；完整词形搜索另行恢复。 */
export function applyNativeCompoundRules(roots, kinds, rules, inflections = null) {
  const invalid = () => new Error('原词形规则应用分支未覆盖');
  if (!Array.isArray(roots) || !roots.length || roots.length > 16 || !Array.isArray(kinds) || !kinds.length || kinds.length > 16 || !Array.isArray(rules) || rules.length !== 32) throw invalid();
  for (const root of roots) if (!root || !Number.isInteger(root.attribute) || root.attribute < 0 || root.attribute > 65535 || typeof root.phones !== 'string' || !root.phones.length || root.phones.length > 128 || root.phones.includes('\0')) throw invalid();
  const selected = kinds.map((kind) => {
    if (!Number.isInteger(kind) || kind < 0 || kind > 31) throw invalid(); const rule = rules[kind];
    if ([0,1,3,29,30].includes(kind) && (!inflections || typeof inflections.append !== 'function' || typeof inflections.replaceFinalWithS !== 'function')) throw invalid();
    if (!rule || typeof rule.phones !== 'string' || !rule.phones.length && kind !== 4 || rule.phones.length > 20 || rule.phones.includes('\0') || !Array.isArray(rule.transitions) || !rule.transitions.length || rule.transitions.length > 4) throw invalid();
    for (const pair of rule.transitions) if (!Number.isInteger(pair.from) || !Number.isInteger(pair.to) || pair.from < 0 || pair.to < 0 || pair.from > 65535 || pair.to > 65535) throw invalid();
    return { ...rule, kind };
  });
  const append = (phones, rule) => {
    if ([0,1,3].includes(rule.kind)) {
      const result = inflections.append(phones, rule.kind === 1 ? 'D' : 'S'); if (result.status !== 0) throw invalid(); return result.phones;
    }
    const stem = [29,30].includes(rule.kind) ? inflections.replaceFinalWithS(phones) : phones;
    return stem + rule.phones;
  };
  const outputs = [], seen = new Set();
  for (const root of roots) {
    let attributes = [root.attribute], phones = root.phones;
    for (const rule of selected) {
      const next = [];
      for (const attribute of attributes) for (const pair of rule.transitions) if (pair.from === attribute && !next.includes(pair.to)) next.push(pair.to);
      if (next.length > 5) throw invalid();
      if (!next.length) { attributes = []; break; }
      attributes = next; phones = append(phones, rule); if (phones.length >= 384) throw invalid();
    }
    for (const attribute of attributes) {
      if (seen.has(attribute)) continue; if (seen.size >= 5) throw invalid();
      seen.add(attribute); outputs.push({ phones, attribute });
    }
  }
  if (outputs.length) return { status: 0, fallback: false, outputs };
  const phones = roots[0].phones + selected.map((rule) => rule.phones).join(''); if (phones.length >= 384) throw invalid();
  for (const pair of selected.at(-1).transitions) if (!seen.has(pair.to)) { seen.add(pair.to); outputs.push({ phones, attribute: pair.to }); }
  return { status: 0, fallback: true, outputs };
}
