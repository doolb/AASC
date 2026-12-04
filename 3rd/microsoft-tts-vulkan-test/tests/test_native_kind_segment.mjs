import {test} from 'node:test';
import assert from 'node:assert/strict';
import {getNativeKindSegment,getNativeKindSegmentPos,getNativeKindSegmentAnchor} from '../native_kind_segment.mjs';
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

test('句段词性串按编号映射，空句段返回空指针',()=>{
  const definitions={attributes:[{name:'N'},{name:'V'}]},words=[{...w('甲'),tag:0},{...w('，',1,2),tag:0},{...w('乙'),tag:1}];
  assert.equal(getNativeKindSegmentPos(words,2,definitions),'乙/V ');
  assert.equal(getNativeKindSegmentPos([{...w('，',1,2),tag:0}],0,definitions),null);
  assert.throws(()=>getNativeKindSegmentPos([{...w('甲'),tag:5}],0,definitions));
});

test('句段起点属性在缺词时使用默认词性',()=>{
  const definitions={defaultTag:1,attributes:[{name:'N'},{name:'unknown'}]};
  assert.deepEqual(getNativeKindSegmentAnchor([{...w('甲'),tag:0}],0,definitions),{6:'甲',7:'N'});
  assert.deepEqual(getNativeKindSegmentAnchor([{...w('，',1,2),tag:0}],0,definitions),{6:'',7:'unknown'});
  assert.throws(()=>getNativeKindSegmentAnchor([w('甲')],0,definitions));
});
