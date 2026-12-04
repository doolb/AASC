import {test} from 'node:test';
import assert from 'node:assert/strict';
import {getNativeKindFollowingIndex,getNativeKindFollowingAttributes} from '../native_kind_following.mjs';
const word=(text,kind,secondarySkip,tag=0,subtype=8)=>({text,kind,secondarySkip,tag,subtype,groupFirst:-1});
test('从句段起点向后跳过辅助标志，排除当前词',()=>{
  const words=[word('甲',0,1),word('乙',0,0),word('丙',0,1),word('丁',0,0)];
  assert.equal(getNativeKindFollowingIndex(words,0),1);assert.equal(getNativeKindFollowingIndex(words,1),3);assert.equal(getNativeKindFollowingIndex(words,3),1);
  const definitions={defaultTag:1,attributes:[{name:'N'},{name:'unknown'}]};
  assert.deepEqual(getNativeKindFollowingAttributes(words,1,definitions),{0:'乙',1:'N',8:'丁',9:'N'});
  assert.deepEqual(getNativeKindFollowingAttributes([word('甲',0,1)],0,definitions),{0:'甲',1:'N',8:'',9:'unknown'});
  assert.throws(()=>getNativeKindFollowingIndex([word('甲',0,2)],0));
});
