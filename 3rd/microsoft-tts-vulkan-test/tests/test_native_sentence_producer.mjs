/** 原plain DOM生产器的段界、游标和状态复用；不读取参考或模型。 */
import test from 'node:test';import assert from 'node:assert/strict';
import {createNativeSentenceProducer,createNativePlainSentenceProducer} from '../native_sentence_producer.mjs';
import {createNativeSentenceAbbreviation} from '../native_sentence_abbreviation.mjs';
const options={language:2052,mode:0,groupBrackets:true,otherListsAbsent:true,special:{entries:[],alternatives:[]},abbreviation:createNativeSentenceAbbreviation({language:2052,otherListsAbsent:true,unicodeVowel:null})};
test('同一请求各段共享scanner，末段结束后保持明确EOF',()=>{
 const producer=createNativePlainSentenceProducer('你好。世界。',options),first=producer.next(),second=producer.next();
 assert.deepEqual([first.text,first.start,first.end],['你好。',0,3]);assert.deepEqual(first.after,{index:2,offset:3,breakFlag:0});
 assert.deepEqual([second.text,second.start,second.end],['世界。',3,6]);assert.deepEqual(second.after,{index:-1,offset:0,breakFlag:1});
 assert.equal(producer.next().status,1);
});
test('句末追加非换行空白，下段跳过换行并保留原来源位置',()=>{
 const producer=createNativePlainSentenceProducer('  甲。\n\n乙。  ',options),first=producer.next(),second=producer.next();
 assert.deepEqual([first.text,first.start,first.end],['  甲。',0,4]);assert.equal(first.after.breakFlag,1);
 assert.deepEqual([second.text,second.start,second.end],['乙。  ',6,10]);
 const english=createNativePlainSentenceProducer('Hello world. Next one.',options);assert.equal(english.next().text,'Hello world. ');assert.equal(english.next().text,'Next one.');
});
test('500前导空白段推进后仍能继续文本，元数据节点与空输入不死循环',()=>{
 const producer=createNativePlainSentenceProducer(' '.repeat(500)+'甲。',options);assert.equal(producer.next().text.length,500);assert.equal(producer.next().text,'甲。');assert.equal(producer.next().status,1);
 const empty=createNativePlainSentenceProducer('',options);assert.equal(empty.next().status,0);assert.equal(empty.next().status,1);
});
test('未知DOM种类、属性和文本长度明确拒绝，不回退成普通字符串',()=>{
 for(const node of [{kind:9,length:1,attribute:0,text:'甲'},{kind:0,length:2,attribute:0,text:'甲'},{kind:0,length:1,attribute:1,text:'甲'},{kind:7,length:1,attribute:0,text:null}])assert.throws(()=>createNativeSentenceProducer([node],options));
 assert.throws(()=>createNativePlainSentenceProducer('a\0b',options));
});
