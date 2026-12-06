import{test}from'node:test';import assert from'node:assert/strict';import{createNativeMixedContextEncoder}from'../native_mixed_context_encoder.mjs';import{projectNativeNormalizedOrigins}from'../native_normalized_origins.mjs';
const voice='Microsoft Xiaoxiao (Natural) - Chinese (Simplified, China)';
function fixture(change=()=>{},encode=null){
 const post={after:[{text:'甲',kind:0,tag:65535,start:0,sourceLength:1,hasAttribute:false},{text:'read',kind:0,tag:65535,start:2,sourceLength:4,hasAttribute:false},{text:'。',kind:0,tag:65535,start:6,sourceLength:1,hasAttribute:false}],prosodyWords:['甲','read','。'],chain:[],normalizations:[]};
 const origins=projectNativeNormalizedOrigins(post),tags=[1,21,80],phones=[String.fromCharCode(1,2,2),null,null];
 const words=origins.map((word,index)=>({...word,tag:tags[index],language:2052,kind:0,subtype:8,start:178+word.start,groupFirst:-1,normalSkip:0,sourceSpanNodes:0,pronNonempty:0,...(index===1?{english:true}:{})}));
 const result={fcsPronunciations:['甲','read','。'].map(word=>({word,attributes:[]})),source:'甲 read。',post,origins,words,tagged:words.map((word,index)=>({word:word.text,tag:word.tag,phones:phones[index]})),pronunciations:words.map((word,index)=>({word:word.text,tag:word.tag,initialPhones:phones[index],phones:phones[index]})),classification:{words:words.map((word,index)=>({...word,...(index===2?{kind:1,subtype:4}:{})}))}};
 change(result);const seen=[];
 const encoder=createNativeMixedContextEncoder({pipeline:{runMixedSegment:()=>result},voice,converter:{entries:[{id:1,name:'B'},{id:2,name:'AH_L'}]},mapping:{convert:()=>({status:0,truncated:false,ids:[20,21,21]})},
  english:{prepare:(text,options)=>{seen.push({text,...options});return encode??{ids:[1,2,14,9,10],speedRatios:[1,1,1,1,1],backendIds:[30]};}},phoneTable:new Map([['-bos-',1],['br0',2],['br1',6],['br4',9],['~',10],['-',8],['b',11],['ah_l',12],['ah_h',13],['hh',14],['punc。',15]])});
 return {encoder,seen};
}
test('混语整链使用实际整句英文POS，中文声调和默认句尾独立保留',()=>{
 const {encoder,seen}=fixture(),result=encoder.prepare('甲 read。');assert.deepEqual(seen,[{text:'read',speed:0,tag:21}]);
 assert.deepEqual(result.ids,[1,2,11,12,12,6,14,9,15,10]);assert.deepEqual(result.words.map(w=>w.backendIds),[[20,21,21],[30]]);
 assert.deepEqual(result.toneGroups,[{lengths:[1],before:[3],after:[3],status:0}]);assert.ok(result.speedRatios.every(value=>value===1));
});
test('来源或POS不一致、标点误带发音和损坏英文边界不能进入模型',()=>{
 for(const change of [r=>r.source='其他',r=>r.words[0].text='乙',r=>r.classification.words[1].tag=1,r=>r.pronunciations[2].phones='x'])assert.throws(()=>fixture(change).encoder.prepare('甲 read。'));
 assert.throws(()=>fixture(()=>{},{ids:[1,2,14,9,10],speedRatios:[1,1,0,1,1],backendIds:[30]}).encoder.prepare('甲 read。'));
 assert.throws(()=>fixture().encoder.prepare('甲 read。',{speed:1}));
});
