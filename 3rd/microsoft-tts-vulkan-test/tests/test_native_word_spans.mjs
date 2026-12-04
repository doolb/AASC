import test from 'node:test';
import assert from 'node:assert/strict';
import { clipNativeWordSpans } from '../native_word_spans.mjs';

test('词边界按UTF16查询范围裁剪，保留间隙并可跨表情', () => {
  const words = [{ start: 0, length: 2 }, { start: 3, length: 4 }, { start: 8, length: 2 }];
  assert.deepEqual(clipNativeWordSpans(words, 10, 1, 8), [{ start: 1, length: 1 }, { start: 3, length: 4 }, { start: 8, length: 1 }]);
  assert.deepEqual(clipNativeWordSpans(words, 10, 2, 1), []);
  assert.deepEqual(words[0], { start: 0, length: 2 });
});

test('词边界裁剪拒绝空查询、重叠、无序和越界', () => {
  const query = (words, start, length) => clipNativeWordSpans(words, 10, start, length);
  assert.throws(() => query([], 0, 0));
  assert.throws(() => query([], 9, 2));
  assert.throws(() => query([{ start: 1, length: 3 }, { start: 2, length: 2 }], 0, 10));
  assert.throws(() => query([{ start: 7, length: 2 }, { start: 3, length: 1 }], 0, 10));
  assert.throws(() => query([{ start: 9, length: 2 }], 0, 10));
});
