import test from 'node:test';
import assert from 'node:assert/strict';
import { createNativePronunciationSelector } from '../native_pronunciation_selector.mjs';

test('发音筛选保留严格阈值、原分类位、重复规则和候选优先次序', () => {
  const flags = new Map([[1, 1], [2, 2], [3, 0]]), a = '\u0001', b = '\u0002', separator = '\u0003';
  const plain = createNativePronunciationSelector({ flags, ratio: 1, rules: [] });
  assert.equal(plain.select('a', a), 0);
  assert.equal(plain.select('ab', a + separator), 1);
  assert.equal(plain.select('a!', a + b), 0);
  assert.equal(plain.select('', ''), 0);
  const repeated = createNativePronunciationSelector({ flags, ratio: 1, rules: [{ pattern: 'x', weight: 1, choices: [a + b] }] });
  assert.equal(repeated.select('xx', a + b + a + b), 0);
  assert.equal(repeated.select('xxx', a + b + a + b), 1);
  assert.equal(repeated.select('AXZ', a + b + a), 1);
  // 原规则按候选列表顺序命中，而非选取发音中最靠前的任一片段。
  const priority = createNativePronunciationSelector({ flags, ratio: 0, rules: [{ pattern: 'x', weight: 3, choices: [b, a] }] });
  assert.equal(priority.select('xx', a + a + b), 0);
  assert.throws(() => plain.select('word', '\u0004'));
  assert.throws(() => plain.select('中', a));
  assert.throws(() => createNativePronunciationSelector({ flags, ratio: Infinity, rules: [] }));
  flags.set(4, 1); assert.throws(() => plain.select('word', '\u0004'));
});
