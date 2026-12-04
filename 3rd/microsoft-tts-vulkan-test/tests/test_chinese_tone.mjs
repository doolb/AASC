import test from 'node:test';
import assert from 'node:assert/strict';
import { thirdToneSandhi } from '../chinese_tone.mjs';

test('第三声按原状态机区分三个、四个、五个连续音节及非第三声边界', () => {
  assert.deepEqual(thirdToneSandhi([3]), [3]);
  assert.deepEqual(thirdToneSandhi([3, 3]), [2, 3]);
  assert.deepEqual(thirdToneSandhi([3, 3, 3]), [2, 2, 3]);
  assert.deepEqual(thirdToneSandhi([3, 3, 3, 3]), [2, 3, 2, 3]);
  assert.deepEqual(thirdToneSandhi([3, 3, 3, 3, 3]), [3, 2, 3, 2, 3]);
  assert.deepEqual(thirdToneSandhi([1, 3, 3, 3, 1]), [1, 2, 2, 3, 1]);
  const input = [0, 1, 2, 4, 5];
  assert.deepEqual(thirdToneSandhi(input), input);
});

test('跨词组处理依赖已经处理过的右侧首音节，并保留输入', () => {
  const tones = [3, 3, 3];
  assert.deepEqual(thirdToneSandhi(tones, [2, 1]), [2, 2, 3]);
  assert.deepEqual(thirdToneSandhi(tones, [1, 2]), [3, 2, 3]);
  assert.deepEqual(thirdToneSandhi(tones, [1, 1, 1]), [3, 2, 3]);
  assert.deepEqual(tones, [3, 3, 3]);
  for (const [input, groups] of [[[], []], [[6], [1]], [[3, 3], [1]], [[3], [0, 1]], [[3], [1.5]]]) {
    assert.throws(() => thirdToneSandhi(input, groups), /无效/u);
  }
});
