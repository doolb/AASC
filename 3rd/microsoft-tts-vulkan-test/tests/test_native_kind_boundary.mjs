import {test} from 'node:test';
import assert from 'node:assert/strict';
import {nativeKindBoundary,getNativeKindBoundaries} from '../native_kind_boundary.mjs';
const word=(start,length,attribute=null)=>({start,length,attribute});
test('来源间隙按无符号32位处理且保留同起点属性分支',()=>{
  assert.equal(nativeKindBoundary(word(0,1),word(2,1)),1);assert.equal(nativeKindBoundary(word(0,2),word(2,1)),0);
  assert.equal(nativeKindBoundary(word(0xffffffff,1),word(1,1)),1);
  assert.equal(nativeKindBoundary(word(2,0,'entity'),word(2,0,'')),1);
  assert.equal(nativeKindBoundary(word(2,0,'sp:default'),word(2,0,'entity')),0);
  assert.equal(nativeKindBoundary(null,word(2,0)),0);
});
test('边界属性沿词序计算并拒绝越界字段',()=>{
  const words=[word(0,1),word(2,1),word(3,1)];assert.deepEqual(getNativeKindBoundaries(words,1),{14:1,15:0});
  assert.throws(()=>nativeKindBoundary(word(-1,0),word(0,0)));assert.throws(()=>getNativeKindBoundaries(words,3));
});
