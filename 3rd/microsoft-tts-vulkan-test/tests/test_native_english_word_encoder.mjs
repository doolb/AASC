import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createNativeEnglishWordEncoder} from '../native_english_word_encoder.mjs';
function fixture({phone='\u0001\u0002\u0003\u0004',status=0,backendIds=[5,6,7,8],truncated=false,missing=false,candidates=1,fallback=null,spellout=null}={}){
  const analyze=(words)=>[{word:words[0],phones:phone}],converter={entries:[{id:1,name:'H'},{id:2,name:'EH'},{id:3,name:'1'},{id:4,name:'L'},{id:5,name:'&'}]};
  const mapping={convert(){return {status,ids:backendIds,truncated};}};
  const phoneTable=new Map([['-bos-',1],['br0',2],['hh',3],['eh1',4],['l',5],['br4',6],['~',7],['-',8]]);
  if(missing)phoneTable.delete('eh1');return createNativeEnglishWordEncoder({analyze,candidateCount:()=>candidates,fallback,spellout,converter,mapping,phoneTable});
}
test('受限英文单词连接词典音素、重音和原后端映射',()=>{
  const result=fixture().prepare('Hello');assert.deepEqual(result.ids,[1,2,3,4,5,6,7]);assert.deepEqual(result.sourceIds,[1,2,3,4]);
  assert.deepEqual(result.backendIds,[5,6,7,8]);assert.ok(result.speedRatios.every((value)=>value===1));
  for(const [word,options] of [['',{}],['IT',{}],['NASA',{}],['two words',{}],['hello',{speed:1}],['x'.repeat(128),{}]])assert.throws(()=>fixture().prepare(word,options));
  assert.deepEqual(fixture({candidates:0,fallback:()=>[1,2,3,4]}).prepare('OpenAI').ids,result.ids);
  for(const options of [{candidates:0},{candidates:0,fallback:()=>[1,0]},{phone:''},{phone:'\u0001\u0009'},{phone:'\u0001\u0005'},{candidates:2},{status:1},{backendIds:[5]},{truncated:true},{missing:true}])assert.throws(()=>fixture(options).prepare('hello'));
});
test('单字母及双大写按原覆盖路径拼读，特殊分隔符仅限该路径',()=>{
  const encoder=fixture({candidates:2,spellout:()=>[1,5,2,3]});
  for(const word of ['a','A','IT'])assert.deepEqual(encoder.prepare(word).ids,[1,2,3,8,4,6,7]);
  for(const word of ['W','w','WA','AW','MW','WW','NASA','BBC','it','iT'])assert.throws(()=>encoder.prepare(word));
  assert.throws(()=>fixture({spellout:()=>[]}).prepare('A'));
  assert.throws(()=>fixture({spellout:()=>[1,0,2,3]}).prepare('AI'));
});
