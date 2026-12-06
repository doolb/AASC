import {test} from 'node:test';import assert from 'node:assert/strict';
import {createNativeTwoEnglishWordsEncoder} from '../native_two_english_words_encoder.mjs';
const fixture=(overrides={})=>createNativeTwoEnglishWordsEncoder({
  classify:(text)=>{const words=text.split(' ').map(word=>({text:word,tag:1,kind:0,subtype:8,normalSkip:0,sourceSpanNodes:0,groupFirst:-1,attribute:null}));return {words,classification:{words}};},
  pronouncer:{prepare:()=>({sourceIds:[1,2,3,4],backendIds:[5,6,7,8]})},
  converter:{entries:[{id:1,name:'H'},{id:2,name:'EH'},{id:3,name:'1'},{id:4,name:'L'}]},
  phoneTable:new Map([['-bos-',1],['br0',2],['hh',3],['eh1',4],['l',5],['br1',6],['br4',7],['~',8],['-',9]]),...overrides
});
test('两个独立词连接原边界与全一速度',()=>{
  const result=fixture().prepare('hello world');
  assert.deepEqual(result.ids,[1,2,3,4,5,6,3,4,5,7,8]);assert.equal(result.words.length,2);assert.ok(result.speedRatios.every((value)=>value===1));
});
test('拒绝多词标点、非默认语速、音色及词链不一致',()=>{
  const encoder=fixture();for(const text of ['hello','hello  world','hello, world','one two three','你好 world'])assert.throws(()=>encoder.prepare(text));
  assert.throws(()=>encoder.prepare('hello world',{speed:1}));assert.throws(()=>encoder.prepare('hello world',{voice:'other'}));
  assert.throws(()=>fixture({classify:()=>({words:[{text:'different',tag:1},{text:'world',tag:1}]})}).prepare('hello world'));
});
