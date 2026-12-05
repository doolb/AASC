import {test} from 'node:test';import assert from 'node:assert/strict';
import {createNativePhoneMapping} from '../native_phone_mapping.mjs';
test('音素映射保留容量、未知输入和原错误状态',()=>{
  const entries=[[1,42],[2,66]],mapping=createNativePhoneMapping(entries);entries[0][1]=9;
  assert.deepEqual(mapping.convert([1,2]),{status:0,ids:[42,66],truncated:false});
  assert.deepEqual(mapping.convert([1,2],2),{status:0,ids:[42],truncated:true});
  assert.deepEqual(mapping.convert([1,3],2),{status:0x80004005,ids:[42],truncated:false});
  assert.deepEqual(mapping.convert([1,2,3],2),{status:0x80004005,ids:[42],truncated:true});
  assert.deepEqual(mapping.convert([1,3,1,1],2),{status:0x80004005,ids:[42],truncated:false});
  assert.deepEqual(mapping.convert([],2),{status:0x80070057,ids:[],truncated:false});
  assert.deepEqual(mapping.convert([1],0),{status:0x80070057,ids:[],truncated:false});
  assert.throws(()=>createNativePhoneMapping([[1,2],[1,3]]));assert.throws(()=>mapping.convert([256]));
});
