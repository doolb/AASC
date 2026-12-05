/** 同次实际候选筛选对照，不将原筛选结果作为独立实现的输入。 */
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readCompoundCandidateReference } from './compound_candidate_reference.mjs';
import { loadNativePronunciationSelector } from './native_pronunciation_selector.mjs';
import { loadNativeLexicon } from './native_lexicon.mjs';
import { readCompoundSelectorRules } from './compound_selector_rules_reference.mjs';

try {
  if (!process.argv[2]) throw new Error('请提供同次候选参考');
  const project = path.dirname(fileURLToPath(import.meta.url)), models = path.resolve(project, '../tts-server/models/extracted');
  const selector = loadNativePronunciationSelector(models), lexicon = loadNativeLexicon(models, 'EnUS');
  if (!selector || !lexicon) throw new Error('缺少独立筛选资源');
  if (fs.existsSync(path.join(process.argv[2], 'compound-selector-rules.txt')) && !selector.matchesRules(readCompoundSelectorRules(process.argv[2]))) throw new Error('独立静态规则与原参考不一致');
  let checked = 0;
  for (const candidate of readCompoundCandidateReference(process.argv[2])) {
    if (!candidate.lookups) throw new Error('缺少同次筛选参考');
    for (let index = 0; index < candidate.lookups.length; index++) {
      const event = candidate.lookups[index]; if (event.method !== 4) continue;
      const phones = candidate.lookups[++index];
      if (!phones || phones.method !== 5 || phones.status !== event.status ||
          event.rules !== undefined && (event.rules !== selector.ruleCount || event.ratio !== selector.ratio) ||
          !lexicon.pronunciations(event.text).some((entry) => entry.phones === phones.text)) throw new Error('同次筛选候选或参数不匹配');
      if (selector.select(event.text, phones.text) !== event.status) throw new Error('独立发音筛选与原版不一致');
      checked++;
    }
  }
  if (!checked) throw new Error('没有实际筛选调用');
  console.log(JSON.stringify({ checked, matched: true, scope: '受限 EnUS 词典候选筛选，完整形态及复合词搜索未覆盖' }));
} catch (error) { console.error(error.message); process.exitCode = 1; }
