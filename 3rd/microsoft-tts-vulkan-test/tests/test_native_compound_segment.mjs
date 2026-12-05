import test from 'node:test';
import assert from 'node:assert/strict';
import { createNativeCompoundSegment } from '../native_compound_segment.mjs';
test('分解入口拒绝混合大写，合并短片段，最终评分允许等于阈值',()=>{
  let searches=0;
  const native=createNativeCompoundSegment({search:()=>{searches++;return{status:0,parts:['a','bc','def']};},lookup:()=>({status:0}),score:()=>({status:0,score:0.97})});
  assert.deepEqual(native.segment('abcdef').parts,['abc','def']);assert.equal(searches,1);
  assert.equal(native.segment('AbcDef').status,1);assert.equal(searches,1);
  const merged=createNativeCompoundSegment({search:()=>({status:0,parts:['ab','c','de','f']}),lookup:()=>({status:0})});
  assert.equal(merged.segment('abcdef').status,1);
  const high=createNativeCompoundSegment({search:()=>({status:0,parts:['abc','def']}),lookup:()=>({status:0}),score:()=>({status:0,score:0.97001})});
  assert.deepEqual(high.segment('abcdef').parts,[]);
});
test('最终分解在查询错误和非法原始片段时拒绝部分结果',()=>{
  const options={search:()=>({status:0,parts:['abc','def']}),lookup:()=>({status:-2147467259})};
  assert.deepEqual(createNativeCompoundSegment(options).segment('abcdef'),{status:1,parts:[],queries:[]});
  assert.throws(()=>createNativeCompoundSegment({...options,search:()=>({status:0,parts:['other']})}).segment('abcdef'));
  assert.throws(()=>createNativeCompoundSegment({...options,minimum:0}));
});
