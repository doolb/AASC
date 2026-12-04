import test from 'node:test';
import assert from 'node:assert/strict';
import { buildNativeWordChain } from '../native_word_chain.mjs';

test('白名单覆盖部分普通词并保留左右裁剪和重复命中', () => {
  const text = '甲乙丙丁戊己庚', words = [{ start: 0, length: 3 }, { start: 3, length: 2 }, { start: 5, length: 2 }];
  assert.deepEqual(buildNativeWordChain(text, words, [[1, 3], [5, 1]], { otherRecognizersInactive: true }), [
    { type: 0, text: '甲', category: '' }, { type: 1, text: '乙丙丁', category: 'WhiteListNER' },
    { type: 0, text: '戊', category: '' }, { type: 1, text: '己', category: 'WhiteListNER' },
    { type: 0, text: '庚', category: '' }
  ]);
});

test('研究词链拒绝未确认的其他识别器及非法白名单范围', () => {
  const words = [{ start: 0, length: 2 }];
  assert.throws(() => buildNativeWordChain('甲乙', words, []));
  assert.throws(() => buildNativeWordChain('甲乙', words, [[0, 2], [1, 1]], { otherRecognizersInactive: true }));
  assert.throws(() => buildNativeWordChain('甲乙', words, [[2, 1]], { otherRecognizersInactive: true }));
});
