import test from 'node:test';
import assert from 'node:assert/strict';
import { applyNativePunctuationChain as apply } from '../native_punctuation_chain.mjs';
const word=(kind,subtype,overrides={})=>({kind,subtype,skip:0,special:0,attributeType:kind===0?0:-1,guardA:0,guardB:0,hasPron:kind===0?1:0,state:2,level:0,marker:0,stateLocked:0,...overrides});
const options={tableCount:0,sentenceType:0,endMode:0};
test('连续标点按原顺序处理，句末使用不同状态',()=>{
  const input=[word(0,-1),word(1,1),word(1,1),word(0,-1),word(1,5),word(1,5)];
  const result=apply(input,options);
  assert.deepEqual(result.map((item)=>[item.state,item.level,item.marker]),[[4,6,0],[2,0,1],[2,0,1],[5,7,0],[2,0,1],[2,0,2]]);
  assert.equal(input[0].state,2);
});
test('句末问号映射句子类型，保护和未知输入明确处理',()=>{
  const result=apply([word(0,-1),word(1,6)],{...options,sentenceType:1});
  assert.equal(result[1].marker,3);assert.equal(result[0].state,5);assert.equal(result[0].level,7);
  assert.throws(()=>apply([word(0,-1)],{...options,endMode:1}));
  assert.throws(()=>apply([word(0,-1)],{...options,sentenceType:6}));
  assert.throws(()=>apply([word(0,-1,{attributeType:2})],options));
  assert.throws(()=>apply([word(1,42)],options));
  assert.throws(()=>apply([word(0,-1)],{...options,tableCount:1}));
});
