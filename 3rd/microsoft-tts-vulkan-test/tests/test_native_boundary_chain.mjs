import test from 'node:test';
import assert from 'node:assert/strict';
import { applyNativeBoundaryChain as apply } from '../native_boundary_chain.mjs';
const w=(kind,pron,marker,locked=0)=>({kind,pronNonempty:pron,marker,boundary:0,boundaryLocked:locked,strength:0});
test('标记作用于最近非空读音词，边界锁只阻止边界码',()=>{
  const result=apply([w(0,1,0,1),w(1,0,1),w(0,1,0),w(1,0,4)],0x804);
  assert.equal(result[0].boundary,0);assert.equal(result[0].strength,5);
  assert.equal(result[2].boundary,1004);assert.equal(result[2].strength,10);
  assert.equal(apply([w(0,1,0),w(1,0,4)],0x409)[0].boundary,1002);
});
