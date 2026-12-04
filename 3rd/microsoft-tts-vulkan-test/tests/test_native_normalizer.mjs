import test from 'node:test';
import assert from 'node:assert/strict';
import { containsNativeNormalizerDigit, normalizeNativeEntity } from '../native_normalizer.mjs';

test('原规范化回退检查原CRT数字和上/下标，不按现代JS字符属性猜测', () => {
  for (const text of ['123', '١', '⁰', '₂', '１', '你好³世界']) assert.equal(containsNativeNormalizerDigit(text), true);
  for (const text of ['', '中文', '😀', '零一二', 'A']) assert.equal(containsNativeNormalizerDigit(text), false);
  assert.throws(() => containsNativeNormalizerDigit(null));
  assert.throws(() => containsNativeNormalizerDigit('a'.repeat(65536)));
});

test('实体规范化保留后缀并按未处理数字回退默认域', () => {
  let output = '十二';
  const network = {
    acceptsScope: (_rule, _mode, scope) => scope === 'sp:default', acceptsRuleMask: () => true, canStart: () => true,
    transitions: (rule, state) => ({ entries: rule === 0 && state === 0 ? [{ label: 1, target: 65535, cost: 0 }] : [] }),
    matchLiterals: (rule, _state, text, offset) => ({ entries: rule === 1 && text.startsWith('12', offset) ?
      [{ arc: 0, target: 65535, consumed: 2, cost: 0 }] : [] }),
    ruleOutput: (rule) => ({ scope: rule === 1 ? 'sp:default' : '', top: rule === 1, output: false,
      order: [], inheritance: [], script: '', attributes: [] }),
    outputGroupForArc: () => 0,
    outputGroup: (_group, _text, start, end) => ({ type: 0, text: output, cost: 0, break: 0, start, end, attributes: [], children: [] })
  };
  assert.deepEqual(normalizeNativeEntity(network, '12 abc', 'sp:missing'), { status: 0, words: ['十二', 'abc'] });
  assert.deepEqual(normalizeNativeEntity(network, '12abc3', 'sp:default'), { status: 1, words: [] });
  output = '12';
  assert.deepEqual(normalizeNativeEntity(network, '12', 'sp:default'), { status: 1, words: [] });
  assert.throws(() => normalizeNativeEntity(network, '', 'sp:default'), /输入/u);
  assert.throws(() => normalizeNativeEntity(network, '12', 'sp:default', { maximumTotalSteps: 1 }), /预算/u);
});
