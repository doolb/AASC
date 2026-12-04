/** 逐例比较原词对象约束与独立研究实现。 */
import path from 'node:path';
import { readReferenceCapture } from './reference_compare.mjs';
import { readPostValidationReference } from './post_validation_reference.mjs';
import { postValidationSample } from './post_validation_samples.mjs';
import { validateNativePostWords } from './native_post_validation.mjs';
try {
  if (!process.argv[2]) throw new Error('请提供隔离参考目录');
  const directory = path.resolve(process.argv[2]);
  readReferenceCapture(directory, { requireComplete: true });
  const expected = readPostValidationReference(directory); let allowed = 0;
  for (let index = 0; index < expected.length; index += 1) {
    const sample = postValidationSample(index), actual = validateNativePostWords(sample.pattern, sample.words, sample.forbiddenTag);
    if (actual !== expected[index]) throw new Error(`原词对象检查结果不一致：${index}`);
    if (actual === 0) allowed += 1;
  }
  console.log(JSON.stringify({ cases: expected.length, allowed, rejected: expected.length - allowed, matched: true,
    scope: '原后分词词对象检查；不代表候选选择或完整词链改写' }));
} catch (error) { console.error(error.message); process.exitCode = 1; }
