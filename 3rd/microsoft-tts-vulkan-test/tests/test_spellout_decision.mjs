import test from 'node:test';import assert from 'node:assert/strict';
import {createNativeSpelloutDecision} from '../native_spellout.mjs';
import {parseSpelloutDecisionProbe,spelloutDecisionCases} from '../spellout_decision_reference.mjs';
test('大写拼读判定使用资源标志并优先处理复合类别',()=>{
  const flags=new Map([['A',1],['B',4],['Y',5]]),decision=createNativeSpelloutDecision({flagsCode:(code)=>flags.get(String.fromCharCode(code))});
  assert.equal(decision.shouldSpell('AAAAA'),true);assert.equal(decision.shouldSpell('BBBBB'),true);assert.equal(decision.shouldSpell('AAAAB'),false);
  assert.equal(decision.shouldSpell('AAAAY'),false);assert.equal(decision.shouldSpell('YYYYY'),true);
  for(const text of ['ABCD','Abcde','A'.repeat(128),''])assert.throws(()=>decision.shouldSpell(text));
});
test('判定探针核验数量、顺序和结束标记',()=>{
  const raw='cases=2\ncase 0 1\ncase 1 0\nend=2\n';assert.deepEqual(parseSpelloutDecisionProbe(raw,{expectedCount:2}),[1,0]);
  for(const bad of [raw.slice(0,-1),raw.replace('end=2','end=1'),raw.replace('case 1','case 0'),raw.replace('case 1 0','case 1 2')])assert.throws(()=>parseSpelloutDecisionProbe(bad,{expectedCount:2}));
  assert.equal([...spelloutDecisionCases()].length,8582);
});
