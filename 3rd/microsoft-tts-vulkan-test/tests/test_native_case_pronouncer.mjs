import {test} from 'node:test';import assert from 'node:assert/strict';import {createNativeCasePronouncer} from '../native_case_pronouncer.mjs';
function fixture({output='Open A/SPELL I/SPELL',consumed=6,candidates=1,code=4,matched=true,unknown=null,pronunciation=null,lexical=null}={}){
  return createNativeCasePronouncer({network:{match(){return {matched,consumed,output};}},spell:{lookup(letter){return letter==='A'?[7]:[8];}},
    lexicon:{pronunciations(){return Array.from({length:candidates},()=>({phones:String.fromCharCode(code,5)}));}},delimiter:2,wordDelimiter:1,unknown,pronunciation,lexical});
}
test('大小写发音按原网络片段和单字母拼读连接',()=>{
  const result=fixture().prepare('OpenAI');assert.deepEqual(result.phones,[4,5,2,7,2,8]);assert.equal(result.fragments.length,3);
  for(const options of [{consumed:4},{candidates:2},{code:1},{output:'Open AI/SPELL'},{output:'Open  A/SPELL'}])assert.throws(()=>fixture(options).prepare('OpenAI'));
  for(const text of ['', 'Open AI', 'OpenAI!', 'é'])assert.throws(()=>fixture().prepare(text));
  assert.equal(fixture({matched:false,consumed:0,output:''}).tryPrepare('Titlecase'),null);
  assert.throws(()=>fixture({matched:false,consumed:0,output:''}).prepare('Titlecase'));
  for(const options of [{matched:false,consumed:2,output:''},{matched:false,consumed:0,output:'partial'},{consumed:2}])assert.throws(()=>fixture(options).tryPrepare('Titlecase'));
  assert.deepEqual(fixture({candidates:0,unknown:()=>[9,10]}).prepare('OpenAI').phones,[9,10,2,7,2,8]);
  assert.throws(()=>fixture({candidates:0,unknown:()=>[1]}).prepare('OpenAI'));
  assert.throws(()=>fixture({candidates:2,unknown:()=>[9]}).prepare('OpenAI'));
});
test('大小写普通片段复用模式1，只有非负空输出才回退原始LTS',()=>{
  const queries=[],lexical=word=>{queries.push(word);return{status:0,phones:'\x09\x0a'};};
  assert.deepEqual(fixture({candidates:2,lexical}).prepare('OpenAI').phones,[9,10,2,7,2,8]);assert.deepEqual(queries,['Open']);
  for(const status of [0,1])assert.deepEqual(fixture({lexical:()=>({status,phones:''}),unknown:()=>[9]}).prepare('OpenAI').phones,[9,2,7,2,8]);
  for(const result of [null,{status:-2147467259,phones:''},{status:1,phones:'\x09'},{status:0,phones:'\0'}]){let calls=0;assert.throws(()=>fixture({lexical:()=>result,unknown:()=>{calls++;return [9];}}).prepare('OpenAI'));assert.equal(calls,0);}
  assert.deepEqual(fixture({output:'i Phone',lexical:word=>{assert.equal(word,'Phone');return{status:0,phones:'\x09'};}}).prepare('iPhone').phones,[8,2,9]);
  assert.throws(()=>fixture({lexical:1}));
});
test('原大小写显式发音注解只替换标签分隔符并保留原片段边界',()=>{
  const seen=[],pronunciation=text=>{seen.push(text);return [9,10,5];};
  const result=fixture({output:'[ey+1+b+iy+1]/PRONUNCIATION A/SPELL',pronunciation}).prepare('ABCDEF');
  assert.deepEqual(seen,['ey 1 b iy 1']);assert.deepEqual(result.phones,[9,10,5,2,7]);
  for(const output of ['[bad]/PRONUNCIATION','[]/PRONUNCIATION','[[ey]]/PRONUNCIATION','[ey]/OTHER'])assert.throws(()=>fixture({output}).prepare('ABCDEF'));
  for(const phones of [[],[0],[1],[256],Array(385).fill(9)])assert.throws(()=>fixture({output:'[ey]/PRONUNCIATION',pronunciation:()=>phones}).prepare('ABCDEF'));
  assert.throws(()=>fixture({pronunciation:1}));
});
