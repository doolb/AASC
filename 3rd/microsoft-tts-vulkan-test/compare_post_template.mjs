/** 比较单星模板Trie的原排名、消费与捕获；不代表后分词管线完整。 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readReferenceCapture } from './reference_compare.mjs';
import { loadNativePostWordbreaker } from './native_post_wordbreaker.mjs';
import { readPostTemplateReference } from './post_template_reference.mjs';
const project = path.dirname(fileURLToPath(import.meta.url));
try {
  if (!process.argv[2]) throw new Error('请提供隔离参考目录');
  const directory = path.resolve(process.argv[2]);
  readReferenceCapture(directory, { requireComplete: true });
  const records = readPostTemplateReference(directory);
  const model = loadNativePostWordbreaker(path.resolve(process.argv[3] || path.join(project, '../tts-server/models/extracted')));
  if (!model) throw new Error('缺少原中文后分词资源');
  const matcher = model.createTemplateMatcher(); let hits = 0, captures = 0;
  for (let index = 0; index < records.length; index += 1) {
    const actual = matcher.match(records[index].key);
    if (JSON.stringify(actual) !== JSON.stringify(records[index].result)) throw new Error(`原模板Trie结果不一致：${index}`);
    if (actual) { hits += 1; captures += actual.captures.length; }
  }
  console.log(JSON.stringify({ cases: records.length, hits, captures, templates: matcher.templateKeys().length, matched: true,
    scope: '本机单星模板Trie；不代表后分词上下文或完整前端' }));
} catch (error) { console.error(error.message); process.exitCode = 1; }
