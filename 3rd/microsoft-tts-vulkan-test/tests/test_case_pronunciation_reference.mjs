import {test} from 'node:test';import assert from 'node:assert/strict';
import {parseCasePronunciationTrace} from '../case_pronunciation_reference.mjs';
test('大小写发音追踪严格校验计数、编码与状态',()=>{
  const line='call=0 status=1 flags=0 lex=123 auxiliary=-1 caller=456 rules=-1 text=00410049 scope= phones= sample=\n';
  assert.deepEqual(parseCasePronunciationTrace(line,1),[{call:0,status:1,flags:0,lex:123,auxiliary:-1,caller:456,rules:-1,text:'AI',scope:'',phones:[],sample:''}]);
  assert.deepEqual(parseCasePronunciationTrace('',0),[]);
  assert.equal(parseCasePronunciationTrace(line.replace('call=0','call=2'),1)[0].call,2);
  assert.deepEqual(parseCasePronunciationTrace(line.replace('call=0','call=3').replace('status=1','status=0').replace('phones=','phones=0001'),1)[0].phones,[1]);
  assert.deepEqual(parseCasePronunciationTrace(line.replace('call=0','call=4').replace('status=1','status=0').replace('phones=','phones=0001'),1)[0].phones,[1]);
  assert.equal(parseCasePronunciationTrace(line.replace('call=0','call=5'),1)[0].call,5);
  assert.equal(parseCasePronunciationTrace(line.replace('call=0','call=6'),1)[0].call,6);
  assert.equal(parseCasePronunciationTrace(line.replace('call=0','call=7'),1)[0].call,7);
  const mapping=line.replace('call=0','call=8').replace('flags=0','flags=1033').replace('lex=123','lex=2052').replace('scope=','scope=0001').replace('phones=','phones=0002');
  assert.deepEqual(parseCasePronunciationTrace(mapping,1)[0].phones,[2]);
  assert.throws(()=>parseCasePronunciationTrace(mapping.replace('scope=0001','scope='+'0001'.repeat(385)),1));
  for(const [text,count] of [[line,0],[line.trimEnd(),1],[line.replace('00410049','004100'),1],[line.replace('lex=123','lex=99999999'),1],[line.replace('phones=','phones=0001'),1],[line,2]])assert.throws(()=>parseCasePronunciationTrace(text,count));
});
