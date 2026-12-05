import test from 'node:test';
import assert from 'node:assert/strict';
import { applyNativeCompoundRules } from '../native_compound_apply.mjs';
test('普通词形应用按属性去重并在无映射时使用首词根回退', () => {
  const rules = Array.from({length:32},(_,kind) => ({ kind, phones: 'ab', transitions: [{from:1,to:2},{from:3,to:2}] }));
  const mapped = applyNativeCompoundRules([{phones:'x',attribute:1},{phones:'y',attribute:3}], [23], rules);
  assert.deepEqual(mapped, {status:0,fallback:false,outputs:[{phones:'xab',attribute:2}]});
  const fallback = applyNativeCompoundRules([{phones:'x',attribute:8},{phones:'y',attribute:9}], [23], rules);
  assert.deepEqual(fallback, {status:0,fallback:true,outputs:[{phones:'xab',attribute:2}]});
  rules[24] = {phones:'cd',transitions:[{from:2,to:4},{from:2,to:5}]};
  assert.deepEqual(applyNativeCompoundRules([{phones:'x',attribute:1}], [23,24], rules).outputs, [{phones:'xabcd',attribute:4},{phones:'xabcd',attribute:5}]);
  assert.throws(() => applyNativeCompoundRules([{phones:'x',attribute:1}], [0], rules));
  assert.throws(() => applyNativeCompoundRules([{phones:'x',attribute:1}], [29], rules));
  rules[11].phones = 'a';
  assert.deepEqual(applyNativeCompoundRules([{phones:'x',attribute:1}], [11], rules).outputs, [{phones:'xa',attribute:2}]);
});
