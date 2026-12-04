import test from 'node:test';
import assert from 'node:assert/strict';
import { selectNativeSilenceAction as select } from '../native_silence_action.mjs';
test('时长和已有标记优先，查找时跳过无读音的普通词',()=>{
  const empty={kind:0,hasPron:false,special:true}, special={kind:1,hasPron:false,special:true};
  assert.equal(select(0,true,[]),'none');
  assert.equal(select(30,true,[special]),'update');
  assert.equal(select(30,false,[empty,special]),'none');
  assert.equal(select(30,false,[empty,{kind:4,hasPron:true,special:false},special]),'insert');
  assert.equal(select(30,false,[empty]),'insert');
  assert.throws(()=>select(-1,false,[]));
});
