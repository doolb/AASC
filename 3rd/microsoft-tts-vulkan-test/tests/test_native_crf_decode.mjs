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

test('CRF回填保存置信度、固定发音和转换失败时原发音', async () => {
  const { writeNativeCrfPronunciation } = await import('../native_crf_decode.mjs');
  const converter = { convert: (label) => label === 'a b' ? { status: 0, ids: [2, 3], truncated: false } : { status: 0x80048016, ids: [], truncated: false } };
  const word = { source: 4, ids: [1] };
  assert.deepEqual(writeNativeCrfPronunciation({ label: 'a%b', confidence: 1 }, word, converter), { status: 0, source: 22, confidence: 1, ids: [2, 3], truncated: false });
  assert.deepEqual(writeNativeCrfPronunciation({ label: 'a%b', confidence: 1 }, { ...word, source: 20 }, converter), { status: 0, source: 20, confidence: 1, ids: [1], truncated: false });
  assert.deepEqual(writeNativeCrfPronunciation({ label: 'x', confidence: 1 }, word, converter), { status: 0x80048016, source: 4, confidence: 1, ids: [1], truncated: false });
  assert.deepEqual(writeNativeCrfPronunciation({ label: 'a%b', confidence: 0.5 }, word, converter), { status: 1, source: 4, confidence: 0.5, ids: [1], truncated: false });
  assert.deepEqual(word, { source: 4, ids: [1] });
});

test('原多音字作用域区分通用、专名与专属模型', async () => {
  const { acceptsNativePolyphonyScope: accepts } = await import('../native_crf_decode.mjs');
  assert.equal(accepts(null, ''), true);
  assert.equal(accepts('name', 'name'), true);
  assert.equal(accepts('general', 'none'), true);
  assert.equal(accepts('general', 'name'), false);
  assert.equal(accepts('general', 'custom', false), true);
  assert.equal(accepts('general', 'custom', true), false);
  assert.throws(() => accepts('general', 'General'));
  assert.equal(accepts('GENERAL', 'general'), false);
});
