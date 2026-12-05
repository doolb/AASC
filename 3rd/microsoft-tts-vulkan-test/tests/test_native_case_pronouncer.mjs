import {test} from 'node:test';import assert from 'node:assert/strict';import {createNativeCasePronouncer} from '../native_case_pronouncer.mjs';
function fixture({output='Open A/SPELL I/SPELL',consumed=6,candidates=1,code=4}={}){
  return createNativeCasePronouncer({network:{match(){return {matched:true,consumed,output};}},spell:{lookup(letter){return letter==='A'?[7]:[8];}},
    lexicon:{pronunciations(){return Array.from({length:candidates},()=>({phones:String.fromCharCode(code,5)}));}},delimiter:2,wordDelimiter:1});
}
test('大小写发音按原网络片段和单字母拼读连接',()=>{
  const result=fixture().prepare('OpenAI');assert.deepEqual(result.phones,[4,5,2,7,2,8]);assert.equal(result.fragments.length,3);
  for(const options of [{consumed:4},{candidates:2},{code:1},{output:'Open AI/SPELL'},{output:'Open  A/SPELL'}])assert.throws(()=>fixture(options).prepare('OpenAI'));
  for(const text of ['', 'Open AI', 'OpenAI!', 'é'])assert.throws(()=>fixture().prepare(text));
});
