import test from 'node:test';
import assert from 'node:assert/strict';
import { previousPronounceableWord as previous } from '../native_previous_pronounceable.mjs';

test('跳过空值、空字符串和不同类别，返回最近符合条件的词', () => {
  const words = [{ kind: 0, text: '甲' }, { kind: 4, text: '' }, { kind: 0, text: null },
    { kind: 5, text: '乙' }, { kind: 4, text: '丙' }, { kind: 1, text: '。' }];
  assert.equal(previous(words, 5), 4);
  assert.equal(previous(words, 4), 0);
  assert.equal(previous(words, 0), -1);
});
test('非法链表或读取值明确失败', () => {
  assert.throws(() => previous([{ kind: -1, text: '' }], 0));
  assert.throws(() => previous([{ kind: 0, text: 'a\0b' }], 0));
  assert.throws(() => previous([{ kind: 0, text: '' }], 1));
});
