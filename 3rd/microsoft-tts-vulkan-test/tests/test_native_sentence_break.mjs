import {test} from 'node:test';
import assert from 'node:assert/strict';
import {projectNativeSentenceBreak} from '../native_sentence_break.mjs';
test('短文本外层保留前导空白、零长度回退与原扫描结束标志',()=>{
  assert.deepEqual(projectNativeSentenceBreak('  你好。',{scannerOffset:3,flag310:1,flag314:0}),{status:1,length:5,flag:1});
  assert.deepEqual(projectNativeSentenceBreak('甲',{scannerOffset:0,flag310:0,flag314:0}),{status:1,length:1,flag:0});
  assert.deepEqual(projectNativeSentenceBreak('',{scannerOffset:0,flag310:0,flag314:0}),{status:1,length:0,flag:0});
  assert.throws(()=>projectNativeSentenceBreak('  甲',{scannerOffset:2,flag310:0,flag314:0}));
  assert.throws(()=>projectNativeSentenceBreak('甲'.repeat(500),{scannerOffset:0,flag310:0,flag314:0}));
});
