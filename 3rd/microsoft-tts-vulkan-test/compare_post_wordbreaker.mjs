/** 逐排名比较原对象与独立读取的后分词替换表。 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readReferenceCapture } from './reference_compare.mjs';
import { loadNativePostWordbreaker } from './native_post_wordbreaker.mjs';
import { readPostWordbreakerTraces } from './post_wordbreaker_trace.mjs';
const project = path.dirname(fileURLToPath(import.meta.url));
try {
  if (!process.argv[2]) throw new Error('请提供隔离参考目录');
  const directory = path.resolve(process.argv[2]);
  readReferenceCapture(directory, { requireComplete: true });
  const traces = readPostWordbreakerTraces(directory);
  const model = loadNativePostWordbreaker(path.resolve(process.argv[3] || path.join(project, '../tts-server/models/extracted')));
  if (!model) throw new Error('缺少原中文后分词资源');
  for (const values of traces) {
    if (values.length !== model.count) throw new Error('原后分词替换数量不一致');
    for (let index = 0; index < values.length; index += 1) {
      if (values[index] !== model.replacementAt(index)) throw new Error(`原后分词替换不一致：${index}`);
    }
  }
  console.log(JSON.stringify({ calls: traces.length, entriesPerCall: model.count, matched: true,
    scope: '原后分词资源替换表；不代表模板匹配或完整词链改写' }));
} catch (error) { console.error(error.message); process.exitCode = 1; }
