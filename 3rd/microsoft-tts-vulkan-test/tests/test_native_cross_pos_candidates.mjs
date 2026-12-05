import {test} from 'node:test';
import assert from 'node:assert/strict';
import {prepareNativeCrossPosCandidates} from '../native_cross_pos_candidates.mjs';
test('跨语言候选保留变体顺序并对中文基础词性去重',()=>{
  const lexicon={lookup(){return [{kind:3,value:'\u0001\u0002\u0003'}];},attributeGroup(id){return [id];}};
  const source={defaultTag:9,hasBase:()=>true,base:(id)=>id},target={defaultTag:90,base:(id)=>id===21?10:id};
  const mapping={convert:(id)=>({status:0,value:new Map([[1,21],[2,1],[3,21]]).get(id)})};
  assert.deepEqual(prepareNativeCrossPosCandidates(lexicon,'read',source,target,mapping),{variants:[21,1,21],candidates:[10,1]});
  assert.throws(()=>prepareNativeCrossPosCandidates(lexicon,'read',source,target,{convert:()=>({status:0x80004005,value:0})}));
});
