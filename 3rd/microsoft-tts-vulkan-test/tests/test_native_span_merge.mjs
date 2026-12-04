import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeNativeSpans } from '../native_span_merge.mjs';

const span = (start, length, tag) => ({ start, length, tag });

test('原跨度合并保持新候选优先及相邻边界，且不修改输入', () => {
  const before = [span(1, 4, 'old'), span(8, 1, 'last')];
  const added = [span(1, 2, 'first'), span(1, 3, 'second'), span(4, 4, 'adjacent')];
  assert.deepEqual(mergeNativeSpans(before, added).map((item) => item.tag), ['second', 'adjacent', 'last']);
  assert.deepEqual(before.map((item) => item.tag), ['old', 'last']);
  assert.deepEqual(mergeNativeSpans(before, []), before);
  assert.notEqual(mergeNativeSpans(before, []), before);
});

test('原跨度合并按uint32回绕，超预算及非法输入明确失败', () => {
  const input = [span(0xffffffff, 2, 'wrap'), span(1, 1, 'after')];
  assert.deepEqual(mergeNativeSpans(input, [span(0, 0, 'zero')]).map((item) => item.tag), ['zero', 'wrap', 'after']);
  assert.throws(() => mergeNativeSpans([span(-1, 1)], []), /无效/);
  assert.throws(() => mergeNativeSpans([span(0, 0x100000000)], []), /无效/);
  assert.throws(() => mergeNativeSpans([span(0, 1)], [span(1, 1)], { maximumSpans: 1 }), /预算/);
  assert.throws(() => mergeNativeSpans([span(0, 1), span(2, 1)], [span(3, 1)], { maximumComparisons: 1 }), /预算/);
});
