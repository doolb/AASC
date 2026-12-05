import {test} from 'node:test';import assert from 'node:assert/strict';import {parseSpelloutProbe} from '../spellout_probe_reference.mjs';
test('拼读探针检查完整结束标记、顺序和输出编码',()=>{
  const text='cases=2\ncase 0 0 0 -\ncase 1 0 2 00010002\nend=2\n';
  assert.deepEqual(parseSpelloutProbe(text,{expectedCount:2}),[{status:0,ids:[]},{status:0,ids:[1,2]}]);
  for(const bad of [text.slice(0,-1),text.replace('end=2','end=1'),text.replace('case 1','case 0'),text.replace('00010002','00010000'),text.replace('0 2 00010002','0 1 00010002')])assert.throws(()=>parseSpelloutProbe(bad,{expectedCount:2}));
});
