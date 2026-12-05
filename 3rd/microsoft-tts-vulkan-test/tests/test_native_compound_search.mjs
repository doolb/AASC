import test from 'node:test';
import assert from 'node:assert/strict';
import { searchNativeCompound } from '../native_compound_search.mjs';
import { selectNativeCompoundSplit } from '../native_compound_split.mjs';
const callback=valid=>(text,before,mode,score)=>({status:Number(valid(text,mode)),after:before,score});
test('搜索按整段、双侧分割和待输出右段顺序保持原文，不丢失未命中片段',()=>{
  const whole=searchNativeCompound('abcdef',{check:callback(()=>true)});assert.deepEqual(whole.parts,['abcdef']);assert.equal(whole.queries.length,1);
  const split=searchNativeCompound('abcdef',{check:callback(text=>['abc','def'].includes(text)),scoring:false});
  assert.deepEqual(split.parts,['abc','def']);assert.deepEqual(split.queries.map(query=>[query.text,query.mode]),[['abcdef',0],['abcdef',2],['abc',2],['def',2]]);
  const right=searchNativeCompound('abcdefgh',{check:callback((text,mode)=>text==='gh'&&mode===1)});assert.deepEqual(right.parts,['abcdef','gh']);
  const left=searchNativeCompound('abcdefgh',{check:callback((text,mode)=>text==='abc'&&mode===2),maximumLongParts:0});assert.deepEqual(left.parts,['abc','defgh']);
  const none=searchNativeCompound('abcdefgh',{check:callback(()=>false)});assert.deepEqual(none.parts,['abcdefgh']);
  assert.throws(()=>searchNativeCompound(''));assert.throws(()=>searchNativeCompound('a',{check:()=>({status:-1})}));
});
test('分割评分保留逆序同分项，并在无普通分割时按短段次序回退',()=>{
  const records=Array.from({length:9},()=>({left:{score:0.5},right:{score:0.5}}));
  assert.equal(selectNativeCompoundSplit(records,0,8,{check:()=>1}).low,5);
  records[3].left.score=0.1;assert.equal(selectNativeCompoundSplit(records,0,8,{check:()=>1}).low,3);
  const fallback=selectNativeCompoundSplit(records,0,8,{check:record=>Number(record===records[7].left||record===records[7].right)});assert.equal(fallback.low,7);
  const missing=selectNativeCompoundSplit(records,1,7,{check:()=>0});assert.equal(missing.found,false);assert.equal(missing.low,1);assert.equal(missing.high,7);
  assert.throws(()=>selectNativeCompoundSplit(records,-1,8,{check:()=>1}));
});
