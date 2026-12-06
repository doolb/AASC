import {test} from 'node:test';import assert from 'node:assert/strict';
import {createNativeEnglishPhraseEncoder} from '../native_english_phrase_encoder.mjs';
const fixture=(overrides={})=>createNativeEnglishPhraseEncoder({
  classify:(text)=>{
    const words=(text.match(/[A-Za-z]+|[,.!?]/gu)||[]).map((word)=>({text:word,tag:1,kind:/^[,!?]$/u.test(word)?1:0,subtype:word===','?1:word==='!'?5:word==='?'?6:8,normalSkip:0,sourceSpanNodes:0,groupFirst:-1,attribute:null}));
    return {words,classification:{words}};
  },
  pronouncer:{prepare:()=>({sourceIds:[1,2,3,4],backendIds:[5,6,7,8]})},
  converter:{entries:[{id:1,name:'H'},{id:2,name:'EH'},{id:3,name:'1'},{id:4,name:'L'}]},
  phoneTable:new Map([['-bos-',1],['br0',2],['hh',3],['eh1',4],['l',5],['br1',6],['br4',7],['~',8],['-',14],['br3',9],['punc,',10],['punc.',11],['punc!',12],['punc?',13]]),...overrides
});
test('短句逐词插入词间边界并保留同长度速度张量',()=>{
  const result=fixture().prepare('one two three');
  assert.deepEqual(result.ids,[1,2,3,4,5,6,3,4,5,6,3,4,5,7,8]);assert.equal(result.words.length,3);assert.ok(result.speedRatios.every((value)=>value===1));
  assert.equal(fixture().prepare('one two three four five six').words.length,6);
});
test('短句明确拒绝超范围和不受支持的输入',()=>{
  const encoder=fixture();for(const text of ['one  two','one,, two','one. two','one two three;','你好 world'])assert.throws(()=>encoder.prepare(text));
  assert.throws(()=>encoder.prepare('one two',{speed:1}));assert.throws(()=>encoder.prepare('one two',{voice:'other'}));
});
test('受限两词句按原序写入逗号及句末标点项',()=>{
  const encoder=fixture();assert.deepEqual(encoder.prepare('hello, world.').ids,[1,2,3,4,5,9,10,2,3,4,5,7,11,8]);
  assert.deepEqual(encoder.prepare('hello world!').ids,[1,2,3,4,5,6,3,4,5,7,12,8]);
});
test('已识别特殊词保留单词编码边界，失败不回退普通候选',()=>{
  const specialKind=(word)=>word==='W'?'mixed':null;
  const specialEncoder={prepare:()=>({ids:[1,2,3,4,5,7,8],speedRatios:[1,1,1,1,1,1,1],backendIds:[5,6]})};
  const result=fixture({specialKind,specialEncoder}).prepare('hello W');
  assert.deepEqual(result.ids,[1,2,3,4,5,6,3,4,5,7,8]);assert.equal(result.words[1].kind,'mixed');assert.equal(result.words[1].sourceIds,null);
  assert.throws(()=>fixture({specialKind,specialEncoder:{prepare(){throw new Error('特殊词未覆盖');}}}).prepare('hello W'),/特殊词未覆盖/u);
  assert.throws(()=>fixture({specialKind,specialEncoder:{prepare:()=>({ids:[1,2,3,7,8],speedRatios:[1],backendIds:[5]})}}).prepare('hello W'));
});

test('普通单句使用原状态机支持多逗号、较长词链及单词句',()=>{
 const encoder=fixture();assert.equal(encoder.prepare('one two three four five six seven eight.').words.length,8);
 assert.equal(encoder.prepare('one').words.length,1);
 const result=encoder.prepare('one, two, three?');assert.deepEqual(result.prosodyBeforeQuote.slice(1).map(w=>w.state),[4,2,4,2,5,2]);
 assert.deepEqual(result.prosodyBeforeQuote.slice(1).map(w=>w.syllables),[1,0,1,0,1,0]);
});
