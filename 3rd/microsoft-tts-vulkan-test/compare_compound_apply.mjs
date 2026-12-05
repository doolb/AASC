/** 仅核验受限规则应用组件；规则序列的独立搜索尚未接入。 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCompoundCandidateReference } from './compound_candidate_reference.mjs';
import { loadNativeEnglishMorphologyRules } from './native_english_morphology_rules.mjs';
import { applyNativeCompoundRules } from './native_compound_apply.mjs';
import { loadNativeEnglishInflections } from './native_english_inflections.mjs';
try {
  if (!process.argv[2]) throw new Error('请提供同次规则应用参考');
  const project = path.dirname(fileURLToPath(import.meta.url)), models = path.resolve(project, '../tts-server/models/extracted'), rules = loadNativeEnglishMorphologyRules(models), inflections = loadNativeEnglishInflections(models);
  if (!rules || !inflections) throw new Error('缺少独立词形定义');
  let checked = 0, fallback = 0, outputs = 0;
  for (const candidate of readCompoundCandidateReference(process.argv[2])) {
    if (!candidate.lookups) throw new Error('缺少规则应用事件');
    for (let index = 0; index < candidate.lookups.length; index++) {
      const event = candidate.lookups[index]; if (event.method !== 11) continue;
      const roots = [], expected = [];
      for (let next = index + 1; next < candidate.lookups.length && ![7,11].includes(candidate.lookups[next].method); next++) {
        const item = candidate.lookups[next];
        if (item.method === 9) roots.push({ phones: item.text, attribute: item.status });
        if (item.method === 10) expected.push({ phones: item.text, attribute: item.status });
      }
      const result = applyNativeCompoundRules(roots, [...event.text].map((ch) => ch.charCodeAt(0) - 1), rules, inflections);
      if (result.status !== event.status || JSON.stringify(result.outputs) !== JSON.stringify(expected)) throw new Error('独立规则应用与原链不一致');
      checked++; fallback += Number(result.fallback); outputs += result.outputs.length;
    }
  }
  if (!checked) throw new Error('没有规则应用调用');
  console.log(JSON.stringify({ checked, fallback, outputs, matched: true, scope: '受限普通规则应用；完整词形及独立搜索未覆盖' }));
} catch (error) { console.error(error.message); process.exitCode = 1; }
