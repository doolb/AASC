import {test} from 'node:test';
import assert from 'node:assert/strict';
import {getNativeKindSecondarySkip} from '../native_kind_visibility.mjs';
import {nativeKindVisibilitySample} from '../kind_visibility_reference.mjs';
test('辅助跳过需来源、发音、类别和常规标志均满足原条件',()=>{
  const base={kind:0,normalSkip:0,sourceSpanNodes:1,pronNonempty:1};
  assert.equal(getNativeKindSecondarySkip(base),0);
  for(const change of [{kind:1},{normalSkip:1},{sourceSpanNodes:0},{pronNonempty:0}])assert.equal(getNativeKindSecondarySkip({...base,...change}),1);
  for(const change of [{kind:-1},{normalSkip:2},{sourceSpanNodes:1025},{pronNonempty:null}])assert.throws(()=>getNativeKindSecondarySkip({...base,...change}));
  assert.throws(()=>nativeKindVisibilitySample(90));
});
