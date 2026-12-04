import {test} from 'node:test';
import assert from 'node:assert/strict';
import {classifyNativeKindSentence} from '../native_kind_sentence.mjs';
test('连续分类反馈前词状态，拒绝未验证的来源和词组',()=>{
  const words=['甲','，','乙'].map((text,i)=>({text,kind:0,subtype:8,tag:0,groupFirst:-1,normalSkip:0,sourceSpanNodes:0,pronNonempty:0,start:i,length:1,attribute:null}));
  const table={attributeCount:20,attributeTypes:Array.from({length:20},(_,i)=>i===10||i===14||i===15?0:1),lookup:(text)=>text==='，'?0:-1,
    findRule:(_key,provider)=>{assert.equal(provider(0),'，');assert.equal(provider(19),'W');return {value:2};}};
  const definitions={defaultTag:0,attributes:[{name:'N'}]},result=classifyNativeKindSentence(table,definitions,words);
  assert.deepEqual(result.steps.map((x)=>x.status),[1,0,1]);
  assert.deepEqual(result.words.map(({kind,subtype})=>({kind,subtype})),[{kind:0,subtype:2},{kind:1,subtype:2},{kind:0,subtype:8}]);
  assert.equal(result.steps[2].attributes[12],'，');assert.equal(words[0].subtype,8);
  for(const change of [{normalSkip:1},{sourceSpanNodes:1},{pronNonempty:1},{groupFirst:0},{kind:4}]){
    assert.throws(()=>classifyNativeKindSentence(table,definitions,[{...words[0],...change},...words.slice(1)]));
  }
});
