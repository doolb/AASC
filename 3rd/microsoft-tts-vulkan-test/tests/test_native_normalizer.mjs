import test from 'node:test';
import assert from 'node:assert/strict';
import { containsNativeNormalizerDigit } from '../native_normalizer.mjs';

test('原规范化回退检查原CRT数字和上/下标，不按现代JS字符属性猜测', () => {
  for (const text of ['123', '١', '⁰', '₂', '１', '你好³世界']) assert.equal(containsNativeNormalizerDigit(text), true);
  for (const text of ['', '中文', '😀', '零一二', 'A']) assert.equal(containsNativeNormalizerDigit(text), false);
  assert.throws(() => containsNativeNormalizerDigit(null));
  assert.throws(() => containsNativeNormalizerDigit('a'.repeat(65536)));
});
