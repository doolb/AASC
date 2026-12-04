import test from 'node:test';
import assert from 'node:assert/strict';
import { applyNativeSentenceEnd } from '../native_sentence_end.mjs';
const word=(skip,pronPointer,locked=0)=>({kind:0,skip,pronPointer,state:2,level:0,boundary:12,boundaryLocked:locked,stateLocked:0});
test('句尾跳过非读音词，边界锁保留已有边界',()=>{
  const result=applyNativeSentenceEnd([word(0,1,1),word(0,0),word(1,1)],0);
  assert.equal(result[0].state,5);assert.equal(result[0].level,7);assert.equal(result[0].boundary,12);
  assert.equal(result[1].state,2);
  assert.equal(applyNativeSentenceEnd([word(1,0)],0)[0].boundary,1002);
  const stateLocked=applyNativeSentenceEnd([{...word(0,1),stateLocked:1}],0);
  assert.equal(stateLocked[0].state,2);assert.equal(stateLocked[0].level,7);
  assert.throws(()=>applyNativeSentenceEnd([word(0,1)],1));
});
