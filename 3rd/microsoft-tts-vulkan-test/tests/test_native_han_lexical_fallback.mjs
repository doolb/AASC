import {test} from 'node:test';import assert from 'node:assert/strict';
import {segmentNativeHanPronunciation,createNativeHanLexicalFallback} from '../native_han_lexical_fallback.mjs';
const text=(...ids)=>String.fromCharCode(...ids),missing={status:0x80048017,ids:null};
test('词典回退按最长前缀缩短且保留首次候选和查询次序',()=>{
 const dict=new Map([['明天',{status:0,ids:[1,2]}],['天',{status:0,ids:[3]}]]);
 const result=segmentNativeHanPronunciation('明天天',{separator:9,query:word=>dict.get(word)??missing});
 assert.equal(result.status,0);assert.equal(result.complete,true);assert.deepEqual(result.ids,[1,2,9,3]);assert.deepEqual(result.queries.map(query=>query.text),['明天天','明天','天']);
});
test('原算法可跳过缺字，完整性证据区分部分命中与全缺失',()=>{
 const options={separator:9,query:word=>word==='天'?{status:0,ids:[3]}:missing};
 const partial=segmentNativeHanPronunciation('甲天',options);assert.equal(partial.status,0);assert.equal(partial.complete,false);assert.deepEqual(partial.ids,[3]);
 const absent=segmentNativeHanPronunciation('甲',options);assert.equal(absent.status,1);assert.equal(absent.complete,false);assert.deepEqual(absent.ids,[]);
 const failed=segmentNativeHanPronunciation('甲',{separator:9,query:()=>({status:0x80004005,ids:null})});assert.equal(failed.status,0x80004005);
});
test('容量不足保留原边界回退成功语义，但完整性禁止截断合成',()=>{
 const query=word=>word==='甲'?{status:0,ids:[1,2]}:word==='乙'?{status:0,ids:[3,4]}:missing;
 const exact=segmentNativeHanPronunciation('甲乙',{separator:9,capacity:6,query});assert.equal(exact.complete,true);assert.deepEqual(exact.ids,[1,2,9,3,4]);
 const short=segmentNativeHanPronunciation('甲乙',{separator:9,capacity:4,query});assert.equal(short.status,0);assert.equal(short.complete,false);assert.equal(short.truncated,true);assert.deepEqual(short.ids,[1,2,9]);
 const zero=segmentNativeHanPronunciation('甲乙',{separator:9,capacity:0,query});assert.equal(zero.status,0x80070057);
 assert.throws(()=>segmentNativeHanPronunciation('甲',{separator:9,secondaryBoundary:NaN,query}));
});
test('来源16仅补空POS，保存初始空值且禁止缺字合成',()=>{
 const entries=new Map([['明天',[{phones:text(1,2),groups:[]}]],['天',[{phones:text(3),groups:[]}]]]);
 const fallback=createNativeHanLexicalFallback({lexicon:{pronunciations:word=>entries.get(word)??[]},converter:{entries:[{name:'-',id:9}]}});
 const word={text:'明天天',tag:80,language:2052,kind:0,attribute:null,normalSkip:0,sourceSpanNodes:0},initial={word:word.text,tag:80,phones:null};
 const [result]=fallback.prepare([word],[initial]);assert.equal(result.source,16);assert.equal(result.initialPhones,null);assert.equal(result.phones,text(1,2,9,3));assert.equal(initial.phones,null);
 const present={...initial,phones:text(5)};assert.equal(fallback.prepare([word],[present])[0],present);
 assert.throws(()=>fallback.prepare([{...word,text:'甲天'}],[{...initial,word:'甲天'}]),{code:'NATIVE_HAN_FALLBACK_UNCOVERED'});
 assert.throws(()=>fallback.prepare([{...word,scope:'name'}],[initial]));
});
