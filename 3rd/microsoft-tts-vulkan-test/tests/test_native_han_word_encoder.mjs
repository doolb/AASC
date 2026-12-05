import {test} from 'node:test';import assert from 'node:assert/strict';import {createNativeHanWordEncoder} from '../native_han_word_encoder.mjs';
function fixture({candidates=1,attribute=null,neutral=false,changed=false}={}){
  const phone=String.fromCharCode(1,2,2,3,4,5,5),result={source:'甲乙',words:[{attribute}],post:{after:[{text:'甲乙',kind:0,tag:65535,start:0,hasAttribute:attribute!==null}],prosodyWords:['甲乙'],chain:attribute===null?[]:[{type:1,start:0,text:'甲乙',category:attribute}],normalizations:attribute===null?[]:[{text:'甲乙',scope:attribute,status:changed?0:1,words:changed?['乙甲']:[]}]},tagged:[{word:'甲乙',phones:phone}]};
  const pipeline={runRequest(){return [result];}},lexicon={pronunciations(){return Array.from({length:candidates},()=>({phones:phone}));}},
    converter={entries:[{id:1,name:'J'},{id:2,name:neutral?'A_M':'A_L'},{id:3,name:'-'},{id:4,name:'Y'},{id:5,name:'B_L'}]},mapping={convert(){return {status:0,ids:[8,9],truncated:false};}},
    phoneTable=new Map([['-bos-',1],['br0',2],['j',3],['a_l',4],['a_h',5],['-',6],['y',7],['b_l',8],['br4',9],['~',10]]);
  return createNativeHanWordEncoder({pipeline,lexicon,converter,mapping,phoneTable,voice:'test voice'});
}
test('受限汉字单词使用原第三声状态机生成完整编码器输入',()=>{
  const result=fixture().prepare('甲乙');assert.deepEqual(result.ids,[1,2,3,4,5,6,7,8,8,9,10]);assert.deepEqual(result.backendIds,[8,9]);assert.ok(result.speedRatios.every((value)=>value===1));
  for(const [text,options] of [['甲',{}],['甲甲',{}],['甲一',{}],['甲乙',{speed:1}]])assert.throws(()=>fixture().prepare(text,options));
  assert.throws(()=>fixture({candidates:2}).prepare('甲乙'));assert.throws(()=>fixture({attribute:'entity'}).prepare('甲乙'));assert.throws(()=>fixture({neutral:true}).prepare('甲乙'));
});
test('白名单词只接受来源一致及规范化不改变文本的单候选',()=>{
  const encoded=fixture({attribute:'WhiteListNER'}).prepare('甲乙');assert.equal(encoded.attribute,'WhiteListNER');
  assert.throws(()=>fixture({attribute:'WhiteListNER',changed:true}).prepare('甲乙'));
  assert.throws(()=>fixture({attribute:'WhiteListNER',candidates:2}).prepare('甲乙'));
});
