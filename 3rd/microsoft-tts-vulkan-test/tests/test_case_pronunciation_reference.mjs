import {test} from 'node:test';import assert from 'node:assert/strict';
import {parseCasePronunciationTrace} from '../case_pronunciation_reference.mjs';
test('大小写发音追踪严格校验计数、编码与状态',()=>{
  const line='call=0 status=1 flags=0 lex=123 auxiliary=-1 caller=456 text=00410049 scope=\n';
  assert.deepEqual(parseCasePronunciationTrace(line,1),[{call:0,status:1,flags:0,lex:123,auxiliary:-1,caller:456,text:'AI',scope:''}]);
  assert.deepEqual(parseCasePronunciationTrace('',0),[]);
  for(const [text,count] of [[line,0],[line.trimEnd(),1],[line.replace('00410049','004100'),1],[line.replace('lex=123','lex=99999999'),1],[line,2]])assert.throws(()=>parseCasePronunciationTrace(text,count));
});
