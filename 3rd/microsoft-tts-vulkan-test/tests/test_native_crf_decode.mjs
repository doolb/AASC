import test from 'node:test';
import assert from 'node:assert/strict';
import { nativeCrfSinglePrediction, selectNativeCrfPronunciation } from '../native_crf_decode.mjs';
test('单词CRF解码保留并列顺序、极端差值与float32概率', () => {
  assert.deepEqual(nativeCrfSinglePrediction([0, 0], ['a', 'b']), { index: 0, label: 'a', confidence: 0.5 });
  assert.deepEqual(nativeCrfSinglePrediction([-100, 0], ['a', 'b']), { index: 1, label: 'b', confidence: 1 });
  assert.equal(nativeCrfSinglePrediction([5, 5, 5], ['a', 'b', 'c']).index, 0);
  assert.throws(() => nativeCrfSinglePrediction([Infinity], ['a']));
  assert.throws(() => nativeCrfSinglePrediction([], []));
});
test('CRF候选按原double 0.6门槛处理float32置信度', () => {
  assert.equal(selectNativeCrfPronunciation({ label: 'a%b', confidence: Math.fround(0.6) }), 'a b');
  assert.equal(selectNativeCrfPronunciation({ label: 'a%b', confidence: 0.5999999642372131 }), null);
  assert.equal(selectNativeCrfPronunciation({ label: 'a%b', confidence: 0.5 }), null);
  assert.throws(() => selectNativeCrfPronunciation({ label: 'a', confidence: NaN }));
});
