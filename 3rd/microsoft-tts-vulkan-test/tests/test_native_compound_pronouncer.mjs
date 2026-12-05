import test from 'node:test';
import assert from 'node:assert/strict';
import { createNativeCompoundPronouncer } from '../native_compound_pronouncer.mjs';
const fixture=()=>({segment:()=>({status:0,parts:['abc','def']}),pronounce:word=>({status:0,phones:word==='abc'?'\x01\x02':'\x02'}),flags:new Map([[1,1],[2,0x10000000],[3,0x40000000]]),delimiter:3});
test('组合保留原音素分界和标记，仅有效音素计数参与长度约束',()=>{
  const native=createNativeCompoundPronouncer(fixture());assert.deepEqual(native.prepare('abcdef').phones,[1,2,3,2]);
  const marks=createNativeCompoundPronouncer({...fixture(),pronounce:()=>({status:0,phones:'\x02'.repeat(20)})});assert.equal(marks.prepare('abcdef').status,0);
  const excessive=createNativeCompoundPronouncer({...fixture(),pronounce:()=>({status:0,phones:'\x01'.repeat(7)})});assert.equal(excessive.prepare('abcdef').status,1);
  assert.throws(()=>createNativeCompoundPronouncer({...fixture(),capacity:3}).prepare('abcdef'));
});
test('组合在片段失败或筛选拒绝时不返回部分音素',()=>{
  const rejected=createNativeCompoundPronouncer({...fixture(),selector:{select:()=>0}});assert.deepEqual(rejected.prepare('abcdef').phones,[]);
  const error=createNativeCompoundPronouncer({...fixture(),pronounce:word=>word==='def'?{status:-2147467259}:{status:0,phones:'\x01'}}).prepare('abcdef');assert.equal(error.status,-2147467259);assert.deepEqual(error.phones,[]);
  assert.throws(()=>createNativeCompoundPronouncer({...fixture(),pronounce:()=>({status:0,phones:'\uffff'})}).prepare('abcdef'));
  assert.throws(()=>createNativeCompoundPronouncer({...fixture(),pronounce:()=>({status:-2147024774})}).prepare('abcdef'));
});
