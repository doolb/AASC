import {test} from 'node:test';
import assert from 'node:assert/strict';
import {getNativeKindSegment} from '../native_kind_segment.mjs';
const w=(text,kind=0,subtype=8,groupFirst=-1)=>({text,kind,subtype,groupFirst});
test('句段在强标点处截断并保留原空格格式',()=>{
  const words=[w('甲'),w('，',1,2),w('乙'),w('。',1,4),w('丙')];
  assert.deepEqual(getNativeKindSegment(words,4),{start:2,10:2,11:' 乙 丙 '});
  assert.deepEqual(getNativeKindSegment([w('，',1,2)],0),{start:null,10:0,11:' '});
});
test('句段按原词组首词跳转并区分类别4',()=>{
  const words=[w('甲'),w('乙',0,8,1),w('丙',0,8,1),w('丁',4),w('戊')];
  assert.deepEqual(getNativeKindSegment(words,4),{start:0,10:5,11:' 甲 乙 丙 戊 '});
  assert.throws(()=>getNativeKindSegment([w('甲',0,8,1)],0));
});
