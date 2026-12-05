import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCompoundMorphologyRules } from '../compound_morphology_rules_reference.mjs';
import { resolveNativeEnglishMorphologyRules } from '../native_english_morphology_rules.mjs';
test('词形规则参考严格校验32条顺序、转换编号和终止标记', () => {
  const rows = Array.from({ length: 32 }, (_, i) => 'rule=' + i + ' flags=0 transitions=1 phones=00010002\ntransition=' + i + ',0 from=1 to=2\n');
  const raw = 'rules=32\n' + rows.join('') + 'end=32\n';
  assert.equal(parseCompoundMorphologyRules(raw).length, 32);
  for (const bad of [raw.slice(0,-1),raw.replace('end=32','end=31'),raw.replace('from=1','from=65535'),raw.replace('rule=4 ','rule=3 '),raw.replace('flags=0','flags=32')]) assert.throws(() => parseCompoundMorphologyRules(bad));
});
test('词形规则名称映射缺失或歧义立即失败', () => {
  assert.throws(() => resolveNativeEnglishMorphologyRules(new Map(), []));
  assert.throws(() => resolveNativeEnglishMorphologyRules(new Map([[1,'K'],[2,'k']]), []));
});
