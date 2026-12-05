import test from 'node:test';
import assert from 'node:assert/strict';
import { createNativeEnglishMorphology } from '../native_english_morphology.mjs';
const MISS=-2147188713,FAIL=-2147467259;
const phoneNames=new Map([[1,'AX'],[2,'L'],[3,'ER'],[4,'IY']]);
const fixture=(lookup)=>{
  const rules=Array.from({length:32},(_,kind)=>({flags:0,phones:kind===4?'':kind===11?'I':kind===15?'N':'E',transitions:[{from:1,to:1}]}));
  rules[5].flags=7;rules[15].flags=2;rules[24].flags=7;
  const inflections={append:(phones,kind)=>({status:0,phones:phones+kind}),replaceFinalWithS:phones=>phones.slice(0,-1)+'S'};
  return {rules,inflections,phoneNames,lookup};
};
test('词形查找遵守补e、原词根及i转y的顺序，普通错误立即停止',()=>{
  const options=fixture(word=>({status:word==='happy'?1:MISS,kept:word==='happy'?[{attribute:1,phones:'H'}]:[]}));
  const native=createNativeEnglishMorphology(options),actual=native.derive('happier');
  assert.deepEqual(actual.queries.map(query=>query.word),['happie','happi','happy']);
  assert.deepEqual(actual.outputs,[{attribute:1,phones:'HE'}]);
  const error=createNativeEnglishMorphology(fixture(()=>({status:FAIL}))).derive('happier');
  assert.equal(error.status,FAIL);assert.deepEqual(error.queries,[{word:'happie',status:FAIL}]);assert.deepEqual(error.outputs,[]);
  assert.equal(native.derive('classs').queries.length,0);
  assert.equal(native.derive('cat').status,MISS);
  assert.throws(()=>native.derive('你好'));assert.throws(()=>native.derive('x'.repeat(128)));
});
test('ably只替换链首并保留外层词尾，资源变更不污染已创建状态机',()=>{
  const options=fixture(word=>({status:word==='noveible'?0:MISS,kept:[{attribute:1,phones:'K'}]}));
  const native=createNativeEnglishMorphology(options);options.rules[11].phones='broken';options.rules[11].transitions[0].to=9;
  const actual=native.derive('noveiblyness');
  assert.deepEqual(actual.queries.map(query=>query.word),['noveibly','noveible']);
  assert.deepEqual(actual.kinds,[11,15]);assert.deepEqual(actual.outputs,[{attribute:1,phones:'KIN'}]);
  assert.throws(()=>createNativeEnglishMorphology({...options,rules:[]}));
  options.rules[5].flags=32;assert.throws(()=>createNativeEnglishMorphology(options));
});
