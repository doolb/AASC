import {test} from 'node:test';import assert from 'node:assert/strict';import {createNativeSingleHanEncoder} from '../native_single_han_encoder.mjs';
function fixture({candidateCount=1,attribute=null,missingPhone=false}={}){
  const phone=String.fromCharCode(1,2,3),result={source:'甲',words:[{attribute}],post:{after:[{text:'甲'}]},tagged:[{word:'甲',phones:phone}]};
  const pipeline={runRequest(){return [result];}},lexicon={pronunciations(){return Array.from({length:candidateCount},()=>({phones:phone}));}},converter={entries:[{id:1,name:'J'},{id:2,name:'A_L'},{id:3,name:'A_H'}]},mapping={convert(){return {status:0,ids:[4,5,6],truncated:false};}};
  const phoneTable=new Map([['-bos-',1],['br0',2],['j',3],['a_l',4],['a_h',5],['br4',6],['~',7]]);if(missingPhone)phoneTable.delete('a_h');
  return createNativeSingleHanEncoder({pipeline,lexicon,converter,mapping,phoneTable,voice:'test voice'});
}
test('受限单汉字编码器输入包含独立音素、停顿和速度',()=>{
  const value=fixture().prepare('甲');assert.deepEqual(value.ids,[1,2,3,4,5,6,7]);assert.deepEqual(value.speedRatios,[1,1,1,1,1,1,1]);assert.deepEqual(value.backendIds,[4,5,6]);
  for(const [text,options] of [['甲乙',{}],['一',{}],['二',{}],['甲',{speed:1}]])assert.throws(()=>fixture().prepare(text,options));
  assert.throws(()=>fixture({candidateCount:2}).prepare('甲'));assert.throws(()=>fixture({attribute:'entity'}).prepare('甲'));assert.throws(()=>fixture({missingPhone:true}).prepare('甲'));
});
