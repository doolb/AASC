import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createNativeCrossPosMapping} from '../native_cross_pos_mapping.mjs';
test('跨语言词性映射区分空值、未命中及多对一',()=>{
  const map=createNativeCrossPosMapping([[3,21],[4,21],[8,79]]);
  assert.equal(map.size,3);assert.deepEqual(map.convert(3),{status:0,value:21});assert.deepEqual(map.convert(4),{status:0,value:21});
  assert.deepEqual(map.convert(5),{status:0x80004005,value:0});assert.deepEqual(map.convert(0),{status:0x80070057,value:null});
  for(const value of [-1,256,1.5,'3'])assert.throws(()=>map.convert(value));
  for(const pairs of [[],[[1,2],[1,3]],[[0,1]],[[2,256]]])assert.throws(()=>createNativeCrossPosMapping(pairs));
});
