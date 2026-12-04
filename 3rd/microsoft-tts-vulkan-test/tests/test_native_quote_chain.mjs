import test from 'node:test';
import assert from 'node:assert/strict';
import { applyNativeQuoteChain as apply } from '../native_quote_chain.mjs';
const w=(kind,pron,syllables)=>({kind,pronNonempty:pron,syllables,state:2,level:0,marker:0,stateLocked:0,guardB:0});
test('长引号范围设置边界并锁定两侧可读词',()=>{
  const words=[w(0,1,2),w(1,0,0),w(0,1,2),w(0,1,2),w(1,0,0),w(0,1,2)];
  const out=apply(words,[{start:1,end:4}],10000);
  assert.equal(out[1].marker,10);assert.equal(out[4].marker,11);
  assert.equal(out[0].state,3);assert.equal(out[0].level,1);assert.equal(out[0].stateLocked,1);assert.equal(out[0].guardB,1);
  assert.equal(out[3].state,3);assert.equal(out[3].level,1);assert.equal(words[0].state,2);
});
test('短范围不改写，句末可读词不作为结束前词调整',()=>{
  const short=[w(1,0,0),w(0,1,2),w(1,0,0)];
  assert.deepEqual(apply(short,[{start:0,end:2}],10000),short);
  const last=[w(1,0,0),w(0,1,2),w(0,1,2),w(1,0,0)];
  assert.equal(apply(last,[{start:0,end:3}],1)[2].state,2);
  assert.throws(()=>apply([{...w(0,1,1),stateLocked:1}],[],10000));
});
