import {test} from 'node:test';import assert from 'node:assert/strict';
import {projectNativeEnglishContextSource as project} from '../native_english_context_source.mjs';
const candidate=(ids,tags)=>({phones:String.fromCharCode(...ids),groups:[tags]});
test('英文前词上下文优先原词典精确POS，其次首候选，不取最终拼读编号',()=>{
 const lexicon={pronunciations:()=>[candidate([16,9,5],[1]),candidate([20,5],[2])]};
 assert.deepEqual(project(lexicon,'WA',2,{sourceIds:[99]}),[20,5]);
 assert.deepEqual(project(lexicon,'WA',3,{sourceIds:[99]}),[16,9,5]);
 assert.deepEqual(project(lexicon,'W',1,{backendIds:[27,17]}),[16,9,5]);
});
test('无词典候选保留真实提供器源和未恢复状态，不产生伪造空发音',()=>{
 const lexicon={pronunciations:()=>[]},source=[21,29,10],result=project(lexicon,'florp',1,{sourceIds:source});
 assert.deepEqual(result,source);assert.notEqual(result,source);assert.ok(Object.isFrozen(result));
 assert.equal(project(lexicon,'brand',1,{backendIds:[1]}),null);
 assert.throws(()=>project(lexicon,'x',1,{sourceIds:[0]}));
 assert.throws(()=>project({pronunciations:()=>[candidate([256],[1])]},'x',1,{}));
 assert.throws(()=>project(lexicon,'x',65536,{}));
});
