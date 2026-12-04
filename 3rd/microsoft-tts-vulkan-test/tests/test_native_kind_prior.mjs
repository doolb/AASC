import {test} from 'node:test';
import assert from 'node:assert/strict';
import {getNativeKindPriorIndices,getNativeKindPriorAttributes} from '../native_kind_prior.mjs';
const w=(text,kind,secondarySkip,tag=0)=>({text,kind,secondarySkip,tag});
test('第一选择只跳过更早节点，第二选择继续向后扫描',()=>{
  const words=[w('甲',0,0),w('乙',0,1),w('，',1,0),w('丙',0,1),w('丁',0,0)];
  assert.deepEqual(getNativeKindPriorIndices(words,3),{first:0,second:4});
  assert.deepEqual(getNativeKindPriorIndices(words,0),{first:null,second:null});
});
test('所选词性由本地编号映射，缺词使用默认值',()=>{
  const definitions={defaultTag:1,attributes:[{name:'N'},{name:'unknown'}]},words=[w('甲',0,1),w('乙',0,1)];
  assert.deepEqual(getNativeKindPriorAttributes(words,1,definitions),{2:'甲',3:'N',4:'',5:'unknown'});
  assert.throws(()=>getNativeKindPriorIndices([w('甲',0,2)],0));
});
