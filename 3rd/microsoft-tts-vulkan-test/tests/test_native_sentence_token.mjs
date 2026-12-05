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
test('受限特殊词元先识别表情并保留光标，其他路径拒绝',()=>{
  const special={entries:['$ab',':)','A'],alternatives:[]};
  assert.deepEqual(projectNativeSentenceToken('$ab!',0,{special}),{status:0,type:3,start:0,length:3,attribute:65,flags:0,end:3});
  assert.deepEqual(projectNativeSentenceToken('X$ab!',1,{special}),{status:0,type:3,start:1,length:3,attribute:65,flags:0,end:4});
  assert.deepEqual(projectNativeSentenceToken(':)',0,{special}),{status:0,type:18,start:0,length:2,attribute:0,flags:0,end:2});
  assert.throws(()=>projectNativeSentenceToken('A!',0,{special}),{code:'NATIVE_SENTENCE_TOKEN_UNCOVERED'});
  assert.throws(()=>projectNativeSentenceToken('$ab中',0,{special}),{code:'NATIVE_SENTENCE_TOKEN_UNCOVERED'});
});
test('单/双 ASCII 字母数字按原属性合并，表情优先',()=>{
  assert.deepEqual(projectNativeSentenceToken('A',0),{status:0,type:3,start:0,length:1,attribute:1,flags:0,end:1});
  assert.deepEqual(projectNativeSentenceToken('12',0),{status:0,type:3,start:0,length:2,attribute:2,flags:0,end:2});
  assert.deepEqual(projectNativeSentenceToken('a1',0),{status:0,type:3,start:0,length:2,attribute:3,flags:0,end:2});
  assert.deepEqual(projectNativeSentenceToken('8D',0),{status:0,type:18,start:0,length:2,attribute:0,flags:0,end:2});
  assert.throws(()=>projectNativeSentenceToken('abc',0),{code:'NATIVE_SENTENCE_TOKEN_UNCOVERED'});
});

test('长 ASCII 串需要语言词表且特殊词命中时拒绝',()=>{
  const special={entries:['foo'],alternatives:[]};
  assert.deepEqual(projectNativeSentenceToken('abc123',0,{special}),{status:0,type:3,start:0,length:6,attribute:3,flags:0,end:6});
  assert.throws(()=>projectNativeSentenceToken('foo',0,{special}),{code:'NATIVE_SENTENCE_TOKEN_UNCOVERED'});
  assert.throws(()=>projectNativeSentenceToken('abc',0),{code:'NATIVE_SENTENCE_TOKEN_UNCOVERED'});
  assert.deepEqual(projectNativeSentenceToken('A'.repeat(499),0,{special}).length,499);
});

test('字母数字首词在受限空白边界停下，并排除特殊词',()=>{
  const special={entries:['foo','foo bar'],alternatives:[]};
  assert.deepEqual(projectNativeSentenceToken('abc 123',0,{special}),{status:0,type:3,start:0,length:3,attribute:1,flags:0,end:3});
  assert.deepEqual(projectNativeSentenceToken('123\tA',0,{special}),{status:0,type:3,start:0,length:3,attribute:2,flags:0,end:3});
  assert.deepEqual(projectNativeSentenceToken('8D ',0,{special}),{status:0,type:18,start:0,length:2,attribute:0,flags:0,end:2});
  assert.throws(()=>projectNativeSentenceToken('foo bar',0,{special}),{code:'NATIVE_SENTENCE_TOKEN_UNCOVERED'});
  assert.throws(()=>projectNativeSentenceToken('123.4',0,{special}),{code:'NATIVE_SENTENCE_TOKEN_UNCOVERED'});
});

test('受限空格和制表符词元连续合并，换行结束',()=>{
  const special={entries:[],alternatives:[]};
  assert.deepEqual(projectNativeSentenceToken('a \t\nB',1,{special}),{status:0,type:1,start:1,length:2,attribute:0,flags:0,end:3});
  assert.deepEqual(projectNativeSentenceToken('\t\t',0,{special}),{status:0,type:1,start:0,length:2,attribute:0,flags:0,end:2});
  assert.deepEqual(projectNativeSentenceToken(' 甲',0,{special}),{status:0,type:1,start:0,length:1,attribute:0,flags:0,end:1});
});

test('空白后 ASCII 词从非零光标开始，检查语言特殊词',()=>{
  const special={entries:['foo'],alternatives:[]};
  assert.deepEqual(projectNativeSentenceToken('A abc 1',2,{special}),{status:0,type:3,start:2,length:3,attribute:1,flags:0,end:5});
  assert.deepEqual(projectNativeSentenceToken('A 12',2,{special}),{status:0,type:3,start:2,length:2,attribute:2,flags:0,end:4});
  assert.throws(()=>projectNativeSentenceToken('A foo',2,{special}),{code:'NATIVE_SENTENCE_TOKEN_UNCOVERED'});
  assert.throws(()=>projectNativeSentenceToken('A,abc',2,{special}),{code:'NATIVE_SENTENCE_TOKEN_UNCOVERED'});
});

test('受限汉字连续词检查数字属性和原特殊词前缀',()=>{
  const special={entries:['特殊'],alternatives:[]};
  assert.deepEqual(projectNativeSentenceToken('甲乙A1',0,{special}),{status:0,type:3,start:0,length:4,attribute:3,flags:0,end:4});
  assert.deepEqual(projectNativeSentenceToken('A甲',0,{special}),{status:0,type:3,start:0,length:2,attribute:1,flags:0,end:2});
  assert.throws(()=>projectNativeSentenceToken('特殊词',0,{special}),{code:'NATIVE_SENTENCE_TOKEN_UNCOVERED'});
  assert.throws(()=>projectNativeSentenceToken('甲乙.2',0,{special}),{code:'NATIVE_SENTENCE_TOKEN_UNCOVERED'});
  assert.throws(()=>projectNativeSentenceToken('甲乙',0),{code:'NATIVE_SENTENCE_TOKEN_UNCOVERED'});
});

test('汉字首词在已验证末尾标点前结束并排除特殊词前缀',()=>{
  const special={entries:['特殊词'],alternatives:[]};
  assert.deepEqual(projectNativeSentenceToken('甲乙1。',0,{special}),{status:0,type:3,start:0,length:3,attribute:3,flags:0,end:3});
  assert.deepEqual(projectNativeSentenceToken('甲！',0,{special}),{status:0,type:3,start:0,length:1,attribute:1,flags:0,end:1});
  assert.throws(()=>projectNativeSentenceToken('特殊。',0,{special}),{code:'NATIVE_SENTENCE_TOKEN_UNCOVERED'});
  assert.deepEqual(projectNativeSentenceToken('甲。乙',0,{special}),{status:0,type:3,start:0,length:1,attribute:1,flags:0,end:1});
  assert.throws(()=>projectNativeSentenceToken('甲.2',0,{special}),{code:'NATIVE_SENTENCE_TOKEN_UNCOVERED'});
});

test('句中中文终止标点单独输出并检查特殊词首字符',()=>{
  const special={entries:[],alternatives:[]};
  assert.deepEqual(projectNativeSentenceToken('甲。乙',1,{special}),{status:0,type:19,start:1,length:1,attribute:0,flags:0,end:2});
  assert.deepEqual(projectNativeSentenceToken('！A',0,{special}),{status:0,type:19,start:0,length:1,attribute:0,flags:0,end:1});
  assert.throws(()=>projectNativeSentenceToken('。甲',0,{special:{entries:['。甲'],alternatives:[]}}),{code:'NATIVE_SENTENCE_TOKEN_UNCOVERED'});
});

test('中文空白后的词使用非零光标并排除特殊词前缀',()=>{
  const special={entries:['特殊词'],alternatives:[]};
  assert.deepEqual(projectNativeSentenceToken('甲 乙A1',2,{special}),{status:0,type:3,start:2,length:3,attribute:3,flags:0,end:5});
  assert.deepEqual(projectNativeSentenceToken('甲 \t乙',1,{special}),{status:0,type:1,start:1,length:2,attribute:0,flags:0,end:3});
  assert.throws(()=>projectNativeSentenceToken('甲 特殊',2,{special}),{code:'NATIVE_SENTENCE_TOKEN_UNCOVERED'});
  assert.throws(()=>projectNativeSentenceToken('甲 乙。',2,{special}),{code:'NATIVE_SENTENCE_TOKEN_UNCOVERED'});
});

test('受限中文终止标点后独立预读普通词',()=>{
  const special={entries:['特殊词'],alternatives:[]};
  assert.deepEqual(projectNativeSentenceToken('甲。乙A1',2,{special}),{status:0,type:3,start:2,length:3,attribute:3,flags:0,end:5});
  assert.deepEqual(projectNativeSentenceToken('甲！123',2,{special}),{status:0,type:3,start:2,length:3,attribute:2,flags:0,end:5});
  assert.throws(()=>projectNativeSentenceToken('甲。特殊',2,{special}),{code:'NATIVE_SENTENCE_TOKEN_UNCOVERED'});
  assert.deepEqual(projectNativeSentenceToken('甲。乙。',2,{special}),{status:0,type:3,start:2,length:1,attribute:1,flags:0,end:3});
});
