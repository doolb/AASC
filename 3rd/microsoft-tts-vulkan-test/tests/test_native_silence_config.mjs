import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseNativeSilenceConfig } from '../native_silence_config.mjs';

const VALID_INI = `[VoiceSetting]
RateAdjustment=100

[SilenceLength]
WordBoundary=0
IntermPhraseBoundary=0
NonPuncIntonationPhraseBoundary=70
ParalStructIntonationPhraseBoundary=120
IntonationPhraseBoundary=250
SentenceBoundary=350
SpeakSessionStart=100
SpeakSessionEnd=200

[Output]
EnableBuffer=false
`;

test('解析 2052.INI 的 [SilenceLength] 区段并构造原 0fb704 停顿表', () => {
  const config = parseNativeSilenceConfig(VALID_INI);
  assert.equal(config.start, 100);
  assert.equal(config.end, 200);
  assert.equal(config.scalePercent, 100);
  assert.equal(config.overrideDuration, 0);
  assert.deepEqual(config.values, [0, 0, 10000, 70, 120, 350, 250, 350, 0]);
  assert.deepEqual(config.durations, [0, 0, 10000, 70, 120, 350, 250, 350]);
});

test('缺少必需键、非法数值或控制字符时明确拒绝', () => {
  assert.throws(() => parseNativeSilenceConfig('[SilenceLength]\nWordBoundary=0\n'));
  assert.throws(() => parseNativeSilenceConfig(VALID_INI.replace('SentenceBoundary=350', 'SentenceBoundary=-1')));
  assert.throws(() => parseNativeSilenceConfig(VALID_INI.replace('SentenceBoundary=350', 'SentenceBoundary=abc')));
  assert.throws(() => parseNativeSilenceConfig(`${VALID_INI}\0`));
  assert.throws(() => parseNativeSilenceConfig(''));
});
