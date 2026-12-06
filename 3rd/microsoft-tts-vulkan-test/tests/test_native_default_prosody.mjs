import {test}from'node:test';import assert from'node:assert/strict';import{projectNativeDefaultProsody}from'../native_default_prosody.mjs';
const word=(text,kind=0,subtype=8)=>({text,kind,subtype,normalSkip:0,sourceSpanNodes:0,groupFirst:-1,attribute:null});
test('原默认链的逗号与问句等级、标记及最后发音词回退',()=>{
 const result=projectNativeDefaultProsody([word('甲'),word(',',1,1),word('乙'),word('?',1,6)],[1,0,1,0]);
 assert.deepEqual(result.beforeQuote.map(item=>[item.kind,item.state,item.level,item.marker]),[[3,5,7,0],[0,4,6,0],[1,2,0,1],[0,5,7,0],[1,2,0,3]]);
 assert.deepEqual(result.words.map(item=>item.state),[4,2,5,2]);assert.equal(result.words[2].boundary,1002);assert.equal(result.words[3].boundary,0);
});
test('没有终止符时只给最后普通发音词设置句尾，不把普通词跨组',()=>{
 const result=projectNativeDefaultProsody([word('甲'),word('乙')],[1,1]);
 assert.deepEqual(result.beforeQuote.slice(1).map(item=>item.state),[2,2]);assert.deepEqual(result.words.map(item=>item.state),[2,5]);
 assert.deepEqual(result.beforeQuote.slice(1).map(item=>item.syllables),[1,1]);
});
test('未知组词、special scope、跳过状态和标点音节不伪造成默认对象',()=>{
 for(const changed of [{normalSkip:1},{sourceSpanNodes:1},{groupFirst:0},{scope:'name'},{attribute:'Date'},{kind:4}])assert.throws(()=>projectNativeDefaultProsody([{...word('甲'),...changed}],[1]));
 assert.throws(()=>projectNativeDefaultProsody([word('?',1,6)],[1]));assert.throws(()=>projectNativeDefaultProsody([word('甲')],[0]));
});

test('显式规范化来源桥保留实体类别和原连续边界保护',()=>{
 const words=[{...word('二零二六年'),attribute:'sp:date',normalizedOrigin:true,normalizedContinues:true},{...word('十二月'),attribute:'sp:date',normalizedOrigin:true,normalizedContinues:false}];
 assert.throws(()=>projectNativeDefaultProsody(words,[5,3]));
 const result=projectNativeDefaultProsody(words,[5,3],{normalizedOrigins:true});
 assert.deepEqual(result.initial.slice(1).map(w=>w.guardA),[1,0]);
 assert.throws(()=>projectNativeDefaultProsody([{...words[0],normalizedOrigin:false}],[5],{normalizedOrigins:true}));
});

test('引号范围按完整词链索引生成，并在真实音节计数后设置锁和边界',()=>{
 const classified=[word('甲'),word('"',1,0),word('乙'),word('丙'),word('"',1,0),word('丁')],patterns=[{left:34,right:34,flag:0}];
 const result=projectNativeDefaultProsody(classified,[1,0,2,2,0,1],{quotePatterns:patterns});
 assert.deepEqual(result.groups,[{start:2,end:5}]);assert.equal(result.afterQuote[2].marker,10);assert.equal(result.afterQuote[5].marker,11);
 for(const index of[1,4]){assert.equal(result.beforeQuote[index].state,2);assert.equal(result.afterQuote[index].state,3);assert.equal(result.afterQuote[index].stateLocked,1);}
 assert.equal(result.words.at(-1).state,5);
});

test('首停顿插在首个发音词前，保留引号/冒号的原链顺序和正确范围索引',()=>{
 for(const text of ['"',':']){
  const source=[word(text,1,text===':'?2:0),word('甲'),word('乙'),word('"',1,0)],result=projectNativeDefaultProsody(source,[0,2,2,0],{quotePatterns:[{left:34,right:34,flag:0}]});
  assert.equal(result.initialSilenceIndex,1);assert.deepEqual(result.beforeQuote.map(w=>w.kind),[1,3,0,0,1]);assert.equal(result.words.length,4);assert.equal(result.words[0].kind,1);
  if(text==='"')assert.deepEqual(result.groups,[{start:0,end:4}]);
 }
});

test('提供停顿配置后独立投影第3次0fb704后续静音词位置与时长',()=>{
 const silenceConfig={durations:[0,0,10000,70,120,350,250,350],scalePercent:100,overrideDuration:0};
 const result=projectNativeDefaultProsody([word('甲'),word(',',1,1),word('乙'),word('?',1,6)],[1,0,1,0],{silenceConfig});
 assert.deepEqual(result.subsequentSilences,[
  {index:2,owner:1,level:6,duration:250},
  {index:5,owner:3,level:7,duration:350}
 ]);
});
