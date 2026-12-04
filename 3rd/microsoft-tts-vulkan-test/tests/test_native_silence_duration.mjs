import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveNativeSilenceDuration as resolve } from '../native_silence_duration.mjs';

const baseWord = { explicitDuration: 0, level: 1, hasAttribute: false, parent: 'none', overrideFlag: 0 };
const baseConfig = { durations: [0, 250], scalePercent: 150, overrideDuration: 23 };
test('原显式停顿时长优先，空配置和越界等级返回零', () => {
  assert.equal(resolve({ ...baseWord, explicitDuration: 9 }, null), 9);
  assert.equal(resolve(baseWord, null), 0);
  assert.equal(resolve({ ...baseWord, level: 2 }, baseConfig), 0);
});
test('关联上下文影响比例，覆盖标记只替换非零结果', () => {
  assert.equal(resolve({ ...baseWord, hasAttribute: true, parent: 'other' }, baseConfig), 375);
  assert.equal(resolve({ ...baseWord, hasAttribute: true, parent: 'self' }, baseConfig), 250);
  assert.equal(resolve({ ...baseWord, parent: 'other' }, baseConfig), 250);
  assert.equal(resolve({ ...baseWord, overrideFlag: 1 }, baseConfig), 23);
  assert.equal(resolve({ ...baseWord, level: 0, overrideFlag: 1 }, baseConfig), 0);
  assert.equal(resolve({ ...baseWord, overrideFlag: 2 }, baseConfig), 250);
});
test('比例乘法按原 uint32 回绕，未知字段值失败', () => {
  assert.equal(resolve({ ...baseWord, hasAttribute: true, parent: 'other' }, { ...baseConfig, durations: [0, 0xffffffff], scalePercent: 150 }), 42949671);
  assert.throws(() => resolve({ ...baseWord, level: -1 }, baseConfig));
  assert.throws(() => resolve({ ...baseWord, parent: 'unknown' }, baseConfig));
  assert.throws(() => resolve(baseWord, { ...baseConfig, durations: [NaN] }));
});
