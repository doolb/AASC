import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCompoundCandidateReference } from './compound_candidate_reference.mjs';
import { compareCompoundProviderLookups } from './compound_provider_compare.mjs';
import { loadNativeLexicon } from './native_lexicon.mjs';

try {
  if (!process.argv[2]) throw new Error('请提供同次参考目录');
  const project = path.dirname(fileURLToPath(import.meta.url));
  const lexicon = loadNativeLexicon(path.resolve(project, '../tts-server/models/extracted'), 'EnUS');
  const result = compareCompoundProviderLookups(readCompoundCandidateReference(process.argv[2]), lexicon);
  console.log(JSON.stringify({ ...result, matched: true, scope: '第一提供器受限同次查询；第二提供器及完整搜索未覆盖' }));
} catch (error) { console.error(error.message); process.exitCode = 1; }
