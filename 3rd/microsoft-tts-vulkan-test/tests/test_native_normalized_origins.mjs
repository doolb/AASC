import {test}from'node:test';import assert from'node:assert/strict';
import{projectNativeNormalizedOrigins}from'../native_normalized_origins.mjs';
const fixture=()=>({after:[{text:'甲',kind:0,tag:65535,start:0,sourceLength:1,hasAttribute:false},{text:'2026年12月5日',kind:0,tag:1,start:1,sourceLength:10,hasAttribute:true}],
 prosodyWords:['甲','二零二六年','十二月','五日'],chain:[{type:1,start:1,text:'2026年12月5日',category:'sp:date'}],normalizations:[{text:'2026年12月5日',scope:'sp:date',status:0,words:['二零二六年','十二月','五日']}]});
test('多输出词继承完整来源与属性，只保护非最后词的连续边界',()=>{
 const result=projectNativeNormalizedOrigins(fixture());
 assert.deepEqual(result.map(word=>[word.text,word.start,word.length,word.tag,word.attribute,word.normalizedContinues]),[
  ['甲',0,1,65535,null,false],['二零二六年',1,10,65535,'sp:date',true],['十二月',1,10,65535,'sp:date',true],['五日',1,10,65535,'sp:date',false]]);
});
test('只有恰为一个输出时继承原词性，规范化未命中保持原词',()=>{
 const f=fixture();f.normalizations[0].words=['二零二六'];f.prosodyWords=['甲','二零二六'];
 assert.equal(projectNativeNormalizedOrigins(f)[1].tag,1);
 f.normalizations[0]={...f.normalizations[0],status:1,words:[]};f.prosodyWords=['甲','2026年12月5日'];
 assert.equal(projectNativeNormalizedOrigins(f)[1].text,'2026年12月5日');
});
test('注解、来源不匹配、缺失或多余调用及输出不一致保持拒绝',()=>{
 for(const change of [f=>f.chain.push({...f.chain[0]}),f=>f.normalizations.splice(0),f=>f.normalizations.push({...f.normalizations[0]}),f=>f.prosodyWords.pop(),f=>f.normalizations[0].words[0]='[pos=NOM]词']){
  const f=fixture();change(f);assert.throws(()=>projectNativeNormalizedOrigins(f));
 }
});

test('来源桥显式使用原文先求出的词性，单输出继承而多输出仍待组内求解',()=>{
 const f=fixture();f.normalizations[0].words=['数字'];f.prosodyWords=['甲','数字'];
 assert.deepEqual(projectNativeNormalizedOrigins(f,{sourceTags:[21,80]}).map(w=>w.tag),[21,80]);
 assert.throws(()=>projectNativeNormalizedOrigins(f,{sourceTags:[80]}));
 assert.throws(()=>projectNativeNormalizedOrigins(f,{sourceTags:[21,65536]}));
});
