/** 逐例比较原 DLL 与独立停顿时长选择结果。 */
import path from 'node:path';
import { readReferenceCapture } from './reference_compare.mjs';
import { readSilenceDurationReference } from './silence_duration_reference.mjs';
import { silenceDurationSample } from './silence_duration_samples.mjs';
import { resolveNativeSilenceDuration } from './native_silence_duration.mjs';
try {
  if (!process.argv[2]) throw new Error('请提供隔离参考目录');
  const directory = path.resolve(process.argv[2]);
  readReferenceCapture(directory, { requireComplete: true });
  const expected = readSilenceDurationReference(directory);
  for (let index = 0; index < expected.length; index += 1) {
    const { word, config } = silenceDurationSample(index);
    if (resolveNativeSilenceDuration(word, config) !== expected[index]) throw new Error(`原停顿时长结果不一致：${index}`);
  }
  console.log(JSON.stringify({ cases: expected.length, matched: true, scope: '停顿时长选择；不代表完整韵律或停顿插入' }));
} catch (error) { console.error(error.message); process.exitCode = 1; }
