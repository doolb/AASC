import {test} from 'node:test';
import assert from 'node:assert/strict';
import {projectNativeSentenceBreak,projectNativeSingleWordBreak,projectNativePlainWordsBreak,projectNativeHanTerminalBreak} from '../native_sentence_break.mjs';
test('短文本外层保留前导空白、零长度回退与原扫描结束标志',()=>{
  assert.deepEqual(projectNativeSentenceBreak('  你好。',{scannerOffset:3,flag310:1,flag314:0}),{status:1,length:5,flag:1});
  assert.deepEqual(projectNativeSentenceBreak('甲',{scannerOffset:0,flag310:0,flag314:0}),{status:1,length:1,flag:0});
  assert.deepEqual(projectNativeSentenceBreak('',{scannerOffset:0,flag310:0,flag314:0}),{status:1,length:0,flag:0});
  assert.throws(()=>projectNativeSentenceBreak('  甲',{scannerOffset:2,flag310:0,flag314:0}));
  assert.throws(()=>projectNativeSentenceBreak('甲'.repeat(500),{scannerOffset:0,flag310:0,flag314:0}));
});

test('单普通词句界从独立词元生成扫描偏移并拒绝其他输入',()=>{
  const special={entries:['special'],alternatives:[]};
  assert.deepEqual(projectNativeSingleWordBreak('甲乙A1',{special}),{scannerOffset:4,flag310:0,flag314:0,status:1,length:4,flag:0});
  for(const text of ['甲。','8D','special','甲 乙',''])assert.throws(()=>projectNativeSingleWordBreak(text,{special}),{code:'NATIVE_SENTENCE_BREAK_UNCOVERED'});
});

test('ASCII 多普通词独立扫描空白和 EOF，排除表情、特殊词和换行',()=>{
  const special={entries:['special'],alternatives:[]};
  assert.deepEqual(projectNativePlainWordsBreak('abc  12\txyz',{special}),{scannerOffset:11,flag310:0,flag314:0,status:1,length:11,flag:0});
  for(const text of ['8D 12','A special','A\nB','A B!',' A B','A '])assert.throws(()=>projectNativePlainWordsBreak(text,{special}),{code:'NATIVE_SENTENCE_BREAK_UNCOVERED'});
});

test('受限中文双词句界由独立词元生成并拒绝未知句型',()=>{
  const special={entries:['特殊词'],alternatives:[]};
  assert.deepEqual(projectNativePlainWordsBreak('甲A 乙1',{special}),{scannerOffset:5,flag310:0,flag314:0,status:1,length:5,flag:0});
  for(const text of ['甲 特殊','甲 乙 丙','甲\n乙','甲 乙。'])assert.throws(()=>projectNativePlainWordsBreak(text,{special}),{code:'NATIVE_SENTENCE_BREAK_UNCOVERED'});
});

test('受限中文终止标点预读生成独立句界和结束标志',()=>{
  const special={entries:['特殊词'],alternatives:[]};
  assert.deepEqual(projectNativeHanTerminalBreak('你好。世界',{special}),{scannerOffset:3,flag310:1,flag314:0,status:1,length:3,flag:1});
  assert.deepEqual(projectNativeHanTerminalBreak('甲！123',{special}),{scannerOffset:2,flag310:1,flag314:0,status:1,length:2,flag:1});
  assert.deepEqual(projectNativeHanTerminalBreak('甲。',{special}),{scannerOffset:2,flag310:1,flag314:0,status:1,length:2,flag:1});
  assert.deepEqual(projectNativeHanTerminalBreak('甲。乙。',{special}),{scannerOffset:2,flag310:1,flag314:0,status:1,length:2,flag:1});
  for(const text of ['甲。特殊','甲。乙。丙','甲，乙','甲。8D'])assert.throws(()=>projectNativeHanTerminalBreak(text,{special}),{code:'NATIVE_SENTENCE_BREAK_UNCOVERED'});
});
