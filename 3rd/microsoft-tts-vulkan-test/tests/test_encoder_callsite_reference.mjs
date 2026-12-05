import {test} from 'node:test';import assert from 'node:assert/strict';import {parseEncoderCallsite} from '../encoder_callsite_reference.mjs';
test('编码器调用点只接受有界模块名和相对地址',()=>{
  assert.deepEqual(parseEncoderCallsite('module=example.dll relative=12ab\nstack=123,456\n'),{module:'example.dll',relative:0x12ab,stack:[0x123,0x456]});
  assert.deepEqual(parseEncoderCallsite('module=unknown relative=0\nstack=unavailable\n'),{module:'unknown',relative:0,stack:null});
  for(const value of ['module=example.dll relative=12ab','module=../x relative=0\nstack=\n','module=x relative=10000000\nstack=\n','module=unknown relative=1\nstack=\n','module=x relative=xyz\nstack=\n','module=x relative=0\nstack=5b0000\n'])assert.throws(()=>parseEncoderCallsite(value));
});
