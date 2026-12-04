/** 与隔离原函数逐例比较标点转换。 */
import path from 'node:path';
import { readReferenceCapture } from './reference_compare.mjs';
import { readPunctuationBreakReference } from './punctuation_break_reference.mjs';
import { punctuationBreakSample } from './punctuation_break_samples.mjs';
import { applyNativePunctuationBreak } from './native_punctuation_break.mjs';
try {
  if (!process.argv[2]) throw new Error('请提供隔离参考目录');
  const directory = path.resolve(process.argv[2]);
  readReferenceCapture(directory, { requireComplete: true });
  const expected = readPunctuationBreakReference(directory);
  for (let index = 0; index < expected.length; index += 1) {
    const sample = punctuationBreakSample(index), result = applyNativePunctuationBreak(sample.punctuation, sample.previous, sample.table);
    const actual = [result.status,result.punctuation.flag,result.previous?.state ?? 0,result.previous?.level ?? 0];
    if (actual.some((value, offset) => value !== expected[index][offset])) throw new Error(`原标点转换结果不一致：${index}`);
  }
  console.log(JSON.stringify({ cases: expected.length, matched: true, scope: '受控虚方法与 ASCII 属性的标点状态转换；不代表完整韵律' }));
} catch (error) { console.error(error.message); process.exitCode = 1; }
