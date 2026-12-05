import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCompoundCandidateReference } from './compound_candidate_reference.mjs';
import { readCompoundMorphologyRules } from './compound_morphology_rules_reference.mjs';
import { loadNativeEnglishMorphologyRules } from './native_english_morphology_rules.mjs';
try {
  if (!process.argv[2]) throw new Error('请提供同次参考目录');
  readCompoundCandidateReference(process.argv[2]);
  const project = path.dirname(fileURLToPath(import.meta.url)), actual = loadNativeEnglishMorphologyRules(path.resolve(project, '../tts-server/models/extracted'));
  if (!actual) throw new Error('缺少原词形定义资源');
  const expected = readCompoundMorphologyRules(process.argv[2]);
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error('独立英语词形规则与原表不一致');
  console.log(JSON.stringify({ rules: actual.length, matched: true, scope: 'EnUS 词形规则元数据；完整运行状态机未覆盖' }));
} catch (error) { console.error(error.message); process.exitCode = 1; }
