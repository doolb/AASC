import {test} from 'node:test';import assert from 'node:assert/strict';
import {selectEligibleMixlingualCases,assertMixlingualBatchIndices} from '../compare_mixlingual_batch.mjs';
test('批量参考重建候选、去重并拒绝遗漏、重复和额外索引',()=>{
  const cases=Array.from({length:2756},()=>({status:1}));for(const index of [0,26,52,53])cases[index]={status:0};
  const expected=selectEligibleMixlingualCases(cases,(word)=>{if(word==='AB')throw new Error('混语单词编码器输入无效或未覆盖');});
  assert.deepEqual(expected,[{index:0,word:'A'},{index:26,word:'a'},{index:52,word:'AA'}]);
  const rows=[{index:0,capture:0,reference:'a'},{index:26,capture:0,reference:'b'},{index:52,capture:0,reference:'c'}];
  assert.equal(assertMixlingualBatchIndices(expected,rows).size,3);
  for(const damaged of [rows.slice(1),[rows[0],rows[1],rows[0]],[rows[0],rows[1],{...rows[2],index:53}],[rows[0],rows[1],{...rows[2],capture:1}]])assert.throws(()=>assertMixlingualBatchIndices(expected,damaged));
  assert.throws(()=>selectEligibleMixlingualCases(cases,()=>{throw new Error('资源损坏');}),/资源损坏/u);
});
