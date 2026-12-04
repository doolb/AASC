import test from 'node:test';
import assert from 'node:assert/strict';
import { applyNativePunctuationBreak as apply } from '../native_punctuation_break.mjs';
const punctuation = {flag:0,setStatus:0,attribute:'CoMmA'};
const previous = {state:2,guardA:0,guardB:0,level:0,setStatus:0};
test('中间标点尊重配置和大小写，只转换副本', () => {
  const matched = apply(punctuation, previous, ['comma']);
  assert.equal(matched.punctuation.flag, 1);
  assert.equal(matched.previous.state, 4);
  assert.equal(matched.previous.level, 4);
  assert.equal(apply(punctuation, previous, ['COMMA']).previous.level, 6);
  assert.equal(punctuation.flag, 0); assert.equal(previous.state, 2);
});
test('保护状态、缺失前词和设置失败阻止后续改写', () => {
  assert.equal(apply(punctuation, { ...previous, state: 4 }, []).previous.level, 0);
  assert.equal(apply(punctuation, { ...previous, guardA: 1 }, []).previous.level, 0);
  assert.equal(apply(punctuation, null, []).punctuation.flag, 1);
  assert.equal(apply({ ...punctuation, setStatus: -1 }, previous, []).punctuation.flag, 0);
  const failed = apply(punctuation, { ...previous, setStatus: -1 }, []);
  assert.equal(failed.status, -1); assert.equal(failed.previous.state, 2);
  assert.throws(() => apply({ ...punctuation, attribute: '，' }, previous, []));
});
