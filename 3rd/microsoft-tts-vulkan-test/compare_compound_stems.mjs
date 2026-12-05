/** 对照同次词根的筛选输入、返回状态及原保留候选链。 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCompoundCandidateReference } from './compound_candidate_reference.mjs';
import { loadNativeCompoundStem } from './native_compound_stem.mjs';
try {
  if (!process.argv[2]) throw new Error('请提供同次词根参考');
  const project = path.dirname(fileURLToPath(import.meta.url)), model = loadNativeCompoundStem(path.resolve(project, '../tts-server/models/extracted'));
  if (!model) throw new Error('缺少独立词根资源');
  let checked = 0, queries = 0, kept = 0;
  for (const candidate of readCompoundCandidateReference(process.argv[2])) {
    if (!candidate.lookups) throw new Error('缺少同次词根事件');
    for (let index = 0; index < candidate.lookups.length; index++) {
      const root = candidate.lookups[index]; if (root.method !== 2) continue;
      if (root.inner !== 0x206b40 || root.filter !== 0 || root.language !== 1033) throw new Error('未覆盖的词根路径');
      const selections = [], survivors = [];
      for (let next = index + 1; next < candidate.lookups.length && candidate.lookups[next].method !== 2; next++) {
        const event = candidate.lookups[next];
        if (event.method === 4) {
          const phones = candidate.lookups[++next]; if (!phones || phones.method !== 5 || phones.status !== event.status || event.text !== root.text) throw new Error('原词根筛选事件不完整');
          selections.push({ phones: phones.text, status: event.status });
        }
        if (event.method === 6) survivors.push({ phones: event.text, attribute: event.status });
      }
      const actual = model.lookup(root.text);
      if (actual.status !== root.status || actual.queries.length !== selections.length || actual.queries.some((entry, i) => entry.phones !== selections[i].phones || entry.status !== selections[i].status) ||
          actual.kept.length !== survivors.length || actual.kept.some((entry, i) => entry.phones !== survivors[i].phones || entry.attribute !== survivors[i].attribute)) throw new Error('独立词根候选与原链不一致');
      checked++; queries += actual.queries.length; kept += actual.kept.length;
    }
  }
  if (!checked) throw new Error('没有同次词根查询');
  console.log(JSON.stringify({ checked, queries, kept, matched: true, scope: '受限小写英语词根；完整词形变换及搜索未覆盖' }));
} catch (error) { console.error(error.message); process.exitCode = 1; }
