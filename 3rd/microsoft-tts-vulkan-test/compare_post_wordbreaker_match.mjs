/** 仅核验原DLL已选中的精确前缀；模板、上下文及未命中均单独计数。 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readReferenceCapture } from './reference_compare.mjs';
import { loadNativePostWordbreaker } from './native_post_wordbreaker.mjs';
import { readPostMatchTrace } from './post_wordbreaker_match.mjs';
const project = path.dirname(fileURLToPath(import.meta.url));
try {
  if (!process.argv[2]) throw new Error('请提供隔离参考目录');
  const directory = path.resolve(process.argv[2]);
  readReferenceCapture(directory, { requireComplete: true });
  const records = readPostMatchTrace(directory);
  const model = loadNativePostWordbreaker(path.resolve(process.argv[3] || path.join(project, '../tts-server/models/extracted')));
  if (!model) throw new Error('缺少原中文后分词资源');
  let exact = 0, other = 0, insideWord = 0;
  for (const record of records) {
    const prefix = model.longest(record.key);
    if (prefix && !prefix.wordBoundary) insideWord += 1;
    if (record.status === 0 && prefix?.wordBoundary && record.index === prefix.index) {
      if (record.pattern !== prefix.pattern) throw new Error('原后分词匹配键不一致');
      exact += 1;
    } else other += 1;
  }
  if (!exact) throw new Error('参考没有可核验的精确匹配');
  console.log(JSON.stringify({ calls: records.length, exactMatched: exact, insideWordPrefixes: insideWord,
    unverifiedOther: other, scope: '仅原DLL已选中的精确前缀；未实现模板、上下文和词链改写' }));
} catch (error) { console.error(error.message); process.exitCode = 1; }
