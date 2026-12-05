import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCompoundSelectorRules } from '../compound_selector_rules_reference.mjs';
test('隔离规则参考校验数量、序号、文本长度及结束标记', () => {
  const raw = 'rules=1\nrule=0 weight=2 length=2 choices=1 pattern=00610062\nchoice=0,0 text=00010002\nend=1\n';
  assert.deepEqual(parseCompoundSelectorRules(raw), [{ pattern: 'ab', weight: 2, choices: ['\u0001\u0002'] }]);
  for (const bad of [raw.slice(0, -1), raw.replace('end=1', 'end=2'), raw.replace('length=2', 'length=1'), raw.replace('choice=0,0', 'choice=0,1'), raw + 'extra\n']) assert.throws(() => parseCompoundSelectorRules(bad));
});
