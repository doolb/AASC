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
  const scan=mapping.replace('call=8','call=9').replace('status=1','status=0').replace('rules=-1','rules=1').replace('phones=0002','phones=').replace('sample=','sample=00123456');
  assert.equal(parseCasePronunciationTrace(scan,1)[0].rules,1);
  assert.throws(()=>parseCasePronunciationTrace(scan.replace('rules=1','rules=2'),1));
  assert.equal(parseCasePronunciationTrace(line.replace('call=0','call=10'),1)[0].call,10);
  assert.deepEqual(parseCasePronunciationTrace(line.replace('call=0','call=11').replace('status=1','status=0').replace('phones=','phones=0001'),1)[0].phones,[1]);
  assert.equal(parseCasePronunciationTrace(line.replace('call=0','call=12'),1)[0].call,12);
  assert.equal(parseCasePronunciationTrace(line.replace('call=0','call=13').replace('sample=','sample=00123456'+'abcdef01'.repeat(4)),1)[0].call,13);
  assert.equal(parseCasePronunciationTrace(line.replace('call=0','call=14'),1)[0].call,14);
  const compose='call=15 status=0 flags=384 lex=1899728 auxiliary=915184 caller=2212980 rules=-1 text=006100620063006400650066 scope=0061006200630020006400650066 phones=00010002 sample=\n';
  assert.deepEqual(parseCasePronunciationTrace(compose,1)[0].phones,[1,2]);
  for(const bad of [compose.replace('auxiliary=915184','auxiliary=1'),compose.replace('flags=384','flags=385'),compose.replace('scope=0061006200630020006400650066','scope=00610062'),compose.replace('phones=00010002','phones=')])assert.throws(()=>parseCasePronunciationTrace(bad,1));
  const selected='call=16 status=0 flags=21 lex=-1 auxiliary=-1 caller=123 rules=-1 text= scope= phones=00010002 sample=\n';
  assert.deepEqual(parseCasePronunciationTrace(selected,1)[0].phones,[1,2]);
  assert.equal(parseCasePronunciationTrace(selected.replace('call=16','call=17').replace('flags=21','flags=0'),1)[0].call,17);
  const written=selected.replace('call=16','call=18').replace('lex=-1 auxiliary=-1','lex=0 auxiliary=21').replace('text=','text=7532');
  assert.equal(parseCasePronunciationTrace(written,1)[0].text,'甲');
  for(const bad of [selected.replace('flags=21','flags=65536'),selected.replace('text=','text=7532'),selected.replace('call=16','call=17'),written.replace('lex=0','lex=-1')])assert.throws(()=>parseCasePronunciationTrace(bad,1));
  for(const [text,count] of [[line,0],[line.trimEnd(),1],[line.replace('00410049','004100'),1],[line.replace('lex=123','lex=99999999'),1],[line.replace('phones=','phones=0001'),1],[line,2]])assert.throws(()=>parseCasePronunciationTrace(text,count));
});

test('FCS属性事件校验类型、数值和失败状态',()=>{
  const numeric='call=19 status=0 flags=11 lex=0 auxiliary=1 caller=123 rules=-1 text=7532 scope=0034003200390034003900360037003200390035 phones= sample=\n';
  assert.equal(parseCasePronunciationTrace(numeric,1)[0].scope,'4294967295');
  const string=numeric.replace('lex=0','lex=1').replace('scope=0034003200390034003900360037003200390035','scope=4e59');
  assert.equal(parseCasePronunciationTrace(string,1)[0].scope,'乙');
  const failed=numeric.replace('status=0','status=-1').replace('lex=0 auxiliary=1','lex=-1 auxiliary=-1').replace('scope=0034003200390034003900360037003200390035','scope=');
  assert.equal(parseCasePronunciationTrace(failed,1)[0].status,-1);
  for(const bad of [numeric.replace('flags=11','flags=28'),numeric.replace('auxiliary=1','auxiliary=0'),numeric.replace('0034003200390034003900360037003200390035','0034003200390034003900360037003200390036'),failed.replace('scope=','scope=0030'),string.replace('phones=','phones=0001')])assert.throws(()=>parseCasePronunciationTrace(bad,1));
});

test('RNN比较及回填结束事件严格核验调用者、模式、来源和输入界限',()=>{
 const compare='call=20 status=0 flags=1 lex=0 auxiliary=-1 caller=1232565 rules=-1 text= scope=00010002 phones=00010002 sample=\n';
 assert.equal(parseCasePronunciationTrace(compare,1)[0].flags,1);
 const done='call=21 status=0 flags=21 lex=1 auxiliary=-1 caller=1231928 rules=-1 text=7532 scope=00010002 phones=00010002 sample=\n';
 assert.equal(parseCasePronunciationTrace(done,1)[0].text,'甲');
 for(const value of [compare.replace('flags=1','flags=2'),compare.replace('caller=1232565','caller=1'),compare.replace('lex=0','lex=2'),done.replace('flags=21','flags=31'),done.replace('scope=00010002','scope='),done.replace('scope=00010002','scope='+'0001'.repeat(385))])assert.throws(()=>parseCasePronunciationTrace(value,1));
});

test('分段回退事件22只接受实际调用点、原POS和语言',()=>{
 const line='call=22 status=0 flags=65535 lex=123 auxiliary=2052 caller=2176334 rules=-1 text=7532 scope= phones=0001 sample=\n';
 assert.equal(parseCasePronunciationTrace(line,1)[0].call,22);
 for(const invalid of [line.replace('flags=65535','flags=80'),line.replace('auxiliary=2052','auxiliary=1033'),line.replace('caller=2176334','caller=0')])assert.throws(()=>parseCasePronunciationTrace(invalid,1));
});
