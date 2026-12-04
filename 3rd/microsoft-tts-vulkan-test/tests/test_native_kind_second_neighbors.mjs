import {test} from 'node:test';
import assert from 'node:assert/strict';
import {getNativeKindSecondNeighbors} from '../native_kind_context.mjs';
test('二级邻词按词链跨两项，越界为空',()=>{
  const words=['甲','乙','丙','丁','戊'].map((text)=>({text}));
  assert.deepEqual(getNativeKindSecondNeighbors(words,2),{19:'甲',20:'戊'});
  assert.deepEqual(getNativeKindSecondNeighbors(words,0),{19:'',20:'丙'});
  assert.deepEqual(getNativeKindSecondNeighbors(words,4),{19:'丙',20:''});
  assert.throws(()=>getNativeKindSecondNeighbors(words,5));
});
