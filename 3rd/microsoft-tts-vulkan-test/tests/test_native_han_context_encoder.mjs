import {test} from 'node:test';import assert from 'node:assert/strict';import {createNativeHanContextEncoder} from '../native_han_context_encoder.mjs';
const phone=(...ids)=>String.fromCharCode(...ids);
function fixture({texts=['甲','乙'],phones=[phone(1,2,2),phone(3,2,2)],final=phones,attribute=null,corrupt=false,tag=1}={}){
 const words=texts.map((text,index)=>({text,tag,language:2052,kind:0,normalSkip:0,sourceSpanNodes:0,groupFirst:-1,attribute:index===0?attribute:null}));
 const result={source:texts.join(''),words,tagged:texts.map((word,index)=>({word,tag,phones:phones[index]})),pronunciations:texts.map((word,index)=>({word,tag,initialPhones:corrupt?'bad':phones[index],phones:final[index]})),post:{after:texts.map((text,index)=>({text,kind:0,tag:65535,start:index,hasAttribute:index===0&&attribute!==null})),prosodyWords:texts,chain:attribute?[{type:1,start:0,text:texts[0],category:attribute}]:[],normalizations:attribute?[{text:texts[0],scope:attribute,status:1,words:[]}]:[]}};
 const punctuation=new Map([[',',1],['?',6],['!',5],['。',4]]);
 result.classification={words:words.map(word=>({...word,kind:punctuation.has(word.text)?1:0,subtype:punctuation.get(word.text)??8}))};
 const lexicon={pronunciations(text){const index=texts.indexOf(text);return [{phones:phones[index],groups:[[1]]}];}};
 return createNativeHanContextEncoder({pipeline:{runRequest:()=>[result]},lexicon,converter:{entries:[{id:1,name:'J'},{id:2,name:'A_L'},{id:3,name:'Y'},{id:4,name:'A_H'},{id:5,name:'-'},{id:6,name:'A_M'}]},mapping:{convert:ids=>({status:0,ids:ids.map(id=>id+20),truncated:false})},phoneTable:new Map([['-bos-',1],['br0',2],['br1',3],['br4',4],['~',5],['-',6],['j',7],['a_l',8],['a_h',9],['y',10],['a_m',11],['punc,',12],['punc?',13],['br3',14]]),voice:'test'});
}
test('整句直接使用上下文最终发音，各普通词独立第三声不跨词合并',()=>{
 const r=fixture().prepare('甲乙');assert.deepEqual(r.ids,[1,2,7,8,8,3,10,8,8,4,5]);assert.deepEqual(r.toneGroups.map(group=>group.after),[[3],[3]]);
 const contextual=fixture({final:[phone(1,2,4),phone(3,6,6)]}).prepare('甲乙');assert.deepEqual(contextual.ids,[1,2,7,8,9,3,10,11,11,4,5]);assert.deepEqual(contextual.words[0].backendIds,[21,22,24]);assert.ok(contextual.speedRatios.every(value=>value===1));
});
test('单词内部三声及重复字按同一音素规则处理',()=>{
 const r=fixture({texts:['甲甲'],phones:[phone(1,2,2,5,1,2,2)]}).prepare('甲甲');assert.deepEqual(r.toneGroups[0].after,[2,3]);assert.deepEqual(r.ids,[1,2,7,8,9,6,7,8,8,4,5]);
});
test('标点使用分类及原韵律状态，全角标点只按原前置映射转换',()=>{
 const encoder=fixture({texts:['甲',',','乙','?'],phones:[phone(1,2,2),null,phone(3,2,2),null]});
 const r=encoder.prepare('甲，乙？');assert.deepEqual(r.ids,[1,2,7,8,8,14,12,2,10,8,8,4,13,5]);assert.equal(r.toneGroups.length,2);assert.equal(r.words.length,2);
 assert.throws(()=>encoder.prepare('丙，丁？'));
});
test('127字输入允许127个非空词，不再人为限制为64词',()=>{
 const result=fixture({texts:Array(127).fill('甲'),phones:Array(127).fill(phone(1,2,2))}).prepare('甲'.repeat(127));assert.equal(result.words.length,127);assert.equal(result.ids.length,511);
});
test('一不保持原词作用范围：单字一读取下一词原调，不跨词改写不',()=>{
 const value=fixture({texts:['一','乙'],phones:[phone(1,4,4),phone(3,4,2)]}).prepare('一乙');assert.deepEqual(value.words.map(word=>word.tones),[[2],[4]]);
 const separate=fixture({texts:['不','乙'],phones:[phone(1,4,2),phone(3,4,2)]}).prepare('不乙');assert.deepEqual(separate.words.map(word=>word.tones),[[4],[4]]);
 const combined=fixture({texts:['不乙'],phones:[phone(1,4,2,5,3,4,2)]}).prepare('不乙');assert.deepEqual(combined.words[0].tones,[2,4]);
});
test('拒绝未知规范化属性、缺少精确POS、坏来源和非汉字或速度',()=>{
 for(const options of [{attribute:'number'},{tag:2},{corrupt:true},{phones:[phone(1,2),phone(3,2,2)]},{final:[phone(1,2,2,5),phone(3,2,2)]}])assert.throws(()=>fixture(options).prepare('甲乙'));
 for(const text of ['abc','甲 乙','甲'.repeat(128)])assert.throws(()=>fixture().prepare(text));assert.throws(()=>fixture().prepare('甲乙',{speed:1}));
 assert.equal(fixture({attribute:'WhiteListNER'}).prepare('甲乙').words.length,2);
});
