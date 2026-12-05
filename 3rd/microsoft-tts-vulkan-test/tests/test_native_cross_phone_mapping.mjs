import {test} from 'node:test';import assert from 'node:assert/strict';import {createNativeCrossPhoneMapping} from '../native_cross_phone_mapping.mjs';
test('跨语言映射跳过未知项并保留两级容量错误语义',()=>{
  const mapping=createNativeCrossPhoneMapping([[1,42],[2,66]]);
  assert.deepEqual(mapping.convert([1,9,2]),{status:0,ids:[42,66],truncated:false});
  assert.deepEqual(mapping.convert([9]),{status:0,ids:[],truncated:false});
  assert.deepEqual(mapping.convert([9],1),{status:0,ids:[],truncated:false});
  assert.deepEqual(mapping.convert([1,2],2),{status:0x8007007a,ids:[42],truncated:true});
  assert.deepEqual(mapping.convert(Array(385).fill(1)),{status:0x8007007a,ids:[],truncated:true});
  assert.deepEqual(mapping.convert(Array(385).fill(1),0),{status:0x8007007a,ids:[],truncated:true});
  assert.deepEqual(mapping.convert(Array(385).fill(9),0),{status:0x80070057,ids:[],truncated:false});
  assert.deepEqual(mapping.convert(Array(385).fill(9),1),{status:0,ids:[],truncated:false});
  assert.deepEqual(mapping.convert([]),{status:0x80070057,ids:[],truncated:false});
  assert.deepEqual(mapping.convert([1],0),{status:0x80070057,ids:[],truncated:false});
  assert.throws(()=>mapping.convert([256]));assert.throws(()=>createNativeCrossPhoneMapping([[1,2],[1,3]]));
});
