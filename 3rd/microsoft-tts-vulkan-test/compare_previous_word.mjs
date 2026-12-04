/** 与隔离原函数逐例比较前词查找结果。 */
import path from 'node:path';
import { readReferenceCapture } from './reference_compare.mjs';
import { readPreviousWordReference } from './previous_word_reference.mjs';
import { previousWordSample } from './previous_word_samples.mjs';
import { previousPronounceableWord } from './native_previous_pronounceable.mjs';
try {
  if (!process.argv[2]) throw new Error('请提供隔离参考目录');
  const directory = path.resolve(process.argv[2]);
  readReferenceCapture(directory, { requireComplete: true });
  const expected = readPreviousWordReference(directory);
  for (let index = 0; index < expected.length; index += 1) {
    if (previousPronounceableWord(previousWordSample(index), 3) !== expected[index]) throw new Error(`原前词查找结果不一致：${index}`);
  }
  console.log(JSON.stringify({ cases: expected.length, matched: true, scope: '受控读取器的前词查找；不代表完整标点或韵律' }));
} catch (error) { console.error(error.message); process.exitCode = 1; }
