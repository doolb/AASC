import test from 'node:test';
import assert from 'node:assert/strict';
import { findNativeEnglishSuffix } from '../native_english_suffix.mjs';

test('英文词尾遵循表顺序、大小写和保留词根长度', () => {
  assert.deepEqual(findNativeEnglishSuffix('foobarish'), { kind: 23, length: 6 });
  assert.deepEqual(findNativeEnglishSuffix('ish'), { kind: -1, length: 3 });
  assert.deepEqual(findNativeEnglishSuffix('abish'), { kind: 23, length: 2 });
  assert.deepEqual(findNativeEnglishSuffix('clearly'), { kind: 13, length: 5 });
  assert.deepEqual(findNativeEnglishSuffix('ISHer'), { kind: 5, length: 3 });
  assert.deepEqual(findNativeEnglishSuffix('abING'), { kind: -1, length: 5 });
  assert.deepEqual(findNativeEnglishSuffix('abcishmore', 6), { kind: 23, length: 3 });
  assert.deepEqual(findNativeEnglishSuffix('', 0), { kind: -1, length: 0 });
  for (const input of [null, '中', '\0', 'a'.repeat(128)]) assert.throws(() => findNativeEnglishSuffix(input));
  assert.throws(() => findNativeEnglishSuffix('abc', 4));
});
