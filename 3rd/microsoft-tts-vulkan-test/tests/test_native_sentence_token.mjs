import {test} from 'node:test';import assert from 'node:assert/strict';import {projectNativeSentenceToken} from '../native_sentence_token.mjs';
test('受限句末词元及EOF，其他字符或多码元后续拒绝',()=>{
  assert.deepEqual(projectNativeSentenceToken('你好:)，再见。',2),{status:0,type:18,start:2,length:2,attribute:0,flags:0,end:4});
  assert.deepEqual(projectNativeSentenceToken('你好:) 再见',2),{status:0,type:18,start:2,length:2,attribute:0,flags:0,end:4});
  assert.deepEqual(projectNativeSentenceToken('x:-) !',1),{status:0,type:18,start:1,length:3,attribute:0,flags:0,end:4});
  assert.deepEqual(projectNativeSentenceToken('甲！',1),{status:0,type:19,start:1,length:1,attribute:0,flags:0,end:2});
  assert.deepEqual(projectNativeSentenceToken('甲!',1),{status:0,type:12,start:1,length:1,attribute:0,flags:0,end:2});
  assert.deepEqual(projectNativeSentenceToken('甲',1),{status:0,type:17,start:1,length:0,attribute:0,flags:0,end:1});
  assert.deepEqual(projectNativeSentenceToken('甲',0),{status:0,type:3,start:0,length:1,attribute:1,flags:0,end:1});
  assert.throws(()=>projectNativeSentenceToken('甲乙',0),{code:'NATIVE_SENTENCE_TOKEN_UNCOVERED'});
  assert.throws(()=>projectNativeSentenceToken('甲乙',1),{code:'NATIVE_SENTENCE_TOKEN_UNCOVERED'});
  assert.throws(()=>projectNativeSentenceToken('！甲',0),{code:'NATIVE_SENTENCE_TOKEN_UNCOVERED'});
  assert.throws(()=>projectNativeSentenceToken('甲',2));
});
