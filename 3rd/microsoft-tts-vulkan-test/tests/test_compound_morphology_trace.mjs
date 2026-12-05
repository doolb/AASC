import test from 'node:test';
import assert from 'node:assert/strict';
import { compareCompoundMorphologyTrace } from '../compound_morphology_trace_compare.mjs';
test('原词形调用链区分成功输出、未命中与截断', () => {
  const success = { text: 'word', lookups: [{ method: 1, text: 'word', status: 0 }, { method: 7, text: 'word', status: 1 }, { method: 8, text: '\u0001\u0002', status: 3 }] };
  const miss = { text: 'other', lookups: [{ method: 1, text: 'other', status: -2147188713 }, { method: 7, text: 'other', status: -2147188713 }] };
  assert.deepEqual(compareCompoundMorphologyTrace([success, miss]), { calls: 2, successes: 1, outputs: 1 });
  assert.throws(() => compareCompoundMorphologyTrace([{ ...success, lookups: success.lookups.slice(0,2) }]));
  assert.throws(() => compareCompoundMorphologyTrace([{ ...success, lookups: success.lookups.slice(1) }]));
  assert.throws(() => compareCompoundMorphologyTrace([{ ...miss, lookups: [...miss.lookups, success.lookups[2]] }]));
  assert.throws(() => compareCompoundMorphologyTrace([]));
});
