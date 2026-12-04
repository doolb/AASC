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

test('一不变调保留序数日期姓名地址及词类型，区分段后声调', async () => {
  const { yiBuToneSandhi } = await import('../chinese_tone.mjs');
  const run = (text, tones, options = {}, following = 0) => yiBuToneSandhi([{ text, ...options }], tones, following);
  assert.deepEqual(run('一个', [1, 5]), [2, 5]);
  assert.deepEqual(run('一天', [1, 1]), [4, 1]);
  assert.deepEqual(run('第一', [4, 4]), [4, 1]);
  assert.deepEqual(run('一月', [4, 4]), [1, 4]);
  assert.deepEqual(run('三点一', [1, 3, 4]), [1, 3, 1]);
  assert.deepEqual(run('一点三', [4, 3, 1]), [1, 3, 1]);
  assert.deepEqual(run('不是', [4, 4]), [2, 4]);
  assert.deepEqual(run('一', [1], {}, 4), [2]);
  assert.deepEqual(run('不', [4], {}, 4), [4]);
  assert.deepEqual(run('一天', [1, 1], { scope: 'name' }), [1, 1]);
  assert.deepEqual(run('一天', [1, 1], { scope: 'name', language: 0x404 }), [4, 1]);
  assert.deepEqual(run('一支路', [1, 1, 4], { scope: 'address' }), [1, 1, 4]);
  assert.deepEqual(run('一A', [1, 4], { scope: 'address' }), [1, 4]);
  for (const type of [13, 14]) assert.deepEqual(run('不是', [4, 4], { type }), [4, 4]);
  const words = [{ text: '不' }, { text: '是' }], tones = [4, 4];
  assert.deepEqual(yiBuToneSandhi(words, tones), [2, 4]);
  assert.deepEqual(tones, [4, 4]);
  assert.throws(() => run('一', []), /无效/u);
  assert.throws(() => run('一', [6]), /无效/u);
  assert.throws(() => run('一', [1], {}, -1), /无效/u);
  assert.throws(() => run('一 ', [1, 1]), /无效/u);
});

test('地址大小写类别覆盖原CRT的标题字母及四个特殊字符', async () => {
  const { isNativeCasedCharacter } = await import('../chinese_tone.mjs');
  for (const value of ['A', 'é', 'ǅ', 'ª', 'º', 'ⁱ', 'ⁿ']) assert.equal(isNativeCasedCharacter(value), true);
  for (const value of ['', '中', '1', 'AA', null]) assert.equal(isNativeCasedCharacter(value), false);
});
