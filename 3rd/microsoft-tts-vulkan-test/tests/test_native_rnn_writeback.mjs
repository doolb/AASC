import {test} from 'node:test';import assert from 'node:assert/strict';
import {createNativePhoneComparator} from '../native_phone_compare.mjs';import {writeNativeRnnPronunciation,createNativeRnnPronunciationWriter} from '../native_rnn_writeback.mjs';
const comparator=createNativePhoneComparator(new Map([[1,0],[2,0],[3,0x10000000],[4,0x40000000],[5,0x40000000]])),initial={source:1,ids:[2]};
test('RNN回填按原序取首个等价词典候选，保留词典重音与边界编号',()=>{
 const result=writeNativeRnnPronunciation([1,4,2],initial,{status:0,candidates:[[2],[3,1,5,2],[1,4,2]]},comparator);
 assert.equal(result.source,21);assert.deepEqual(result.ids,[3,1,5,2]);assert.equal(result.candidateIndex,1);assert.equal(result.written,true);assert.deepEqual(result.comparisons.map(x=>x.matched),[false,true]);assert.deepEqual(initial.ids,[2]);
});
test('精确MISS、空命中、未匹配和负查询状态不混用回退',()=>{
 const miss=writeNativeRnnPronunciation([1],initial,{status:0x80048017,candidates:null},comparator);assert.equal(miss.fallback,true);assert.deepEqual(miss.ids,[1]);
 for(const candidates of [[],[[2]]]){const r=writeNativeRnnPronunciation([1],initial,{status:0,candidates},comparator);assert.equal(r.written,false);assert.deepEqual(r.ids,[2]);}
 const error=writeNativeRnnPronunciation([1],initial,{status:-2147467259,candidates:null},comparator);assert.equal(error.status,0x80004005);assert.equal(error.written,false);
 const fixed=writeNativeRnnPronunciation([1],{...initial,source:20},{status:0x80048017,candidates:null},comparator);assert.equal(fixed.source,20);assert.deepEqual(fixed.ids,[2]);assert.equal(fixed.written,false);
});
test('词典适配器保留真实MISS与转换先后，未知scope和损坏输出拒绝',()=>{
 let calls=0;const options={comparator,converter:{convert(text,capacity){assert.equal(capacity,384);return {status:0,ids:[1],truncated:false};}},lexicon:{lookup(){calls++;return null;},attributeGroup(){throw Error('不应调用');}}};
 const word={text:'甲',language:2052,kind:0},writer=createNativeRnnPronunciationWriter(options);assert.equal(writer(word,'A',initial).source,21);assert.equal(calls,1);
 assert.throws(()=>writer({...word,scope:'name'},'A',initial));assert.throws(()=>writer({...word,attribute:'name'},'A',initial));
 const bad=createNativeRnnPronunciationWriter({...options,converter:{convert:()=>({status:0x80048016,ids:[],truncated:false})}});assert.throws(()=>bad(word,'X',initial));assert.equal(calls,1);
 assert.throws(()=>writeNativeRnnPronunciation([0],initial,{status:0,candidates:[]},comparator));assert.throws(()=>writeNativeRnnPronunciation([1],initial,{status:0x80048017,candidates:[]},comparator));
});
