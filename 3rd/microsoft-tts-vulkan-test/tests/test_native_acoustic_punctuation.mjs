/** 原声学资源解析与消费选择的可移植自测。 */
import test from'node:test';import assert from'node:assert/strict';
import{parseNativeAcousticPunctuation,createNativeAcousticPunctuation}from'../native_acoustic_punctuation.mjs';
import{parseNativeAcousticPhones}from'../native_acoustic_phones.mjs';
test('复现每行EF删除及有序重复键，不用通用trim/split修正原资源行为',()=>{
 const rows=parseNativeAcousticPunctuation(Buffer.from('. . 1\r\n， ， 3\r\n… … 1\r\n… , 3\r\n\r\n'));
 assert.deepEqual(rows,[{input:'.',output:'punc.',priority:1},{input:'，',output:'punc3',priority:99},{input:'…',output:'punc…',priority:1},{input:'…',output:'punc,',priority:3}]);
 const native=createNativeAcousticPunctuation(rows);assert.deepEqual(native.map('…'),{output:'punc…',priority:1});assert.deepEqual(native.map('"'),{output:'',priority:99});
 assert.deepEqual(createNativeAcousticPunctuation([]).map('"'),{output:'punc"',priority:99});
 assert.throws(()=>parseNativeAcousticPunctuation(Buffer.from([0])));assert.throws(()=>createNativeAcousticPunctuation([{input:'x',output:'y',priority:NaN}]));
});
test('连续标点逐项比较原首项，不能改成保留中间最优项',()=>{
 const native=createNativeAcousticPunctuation([{input:',',output:'punc,',priority:2},{input:'!',output:'punc!',priority:1},{input:':',output:'punc:',priority:3}]);
 assert.deepEqual(native.consume([{kind:1,text:','},{kind:1,text:'!'},{kind:1,text:':'},{kind:0,text:'甲'}],0),{output:'punc,',end:2});
 assert.deepEqual(native.consume([{kind:0,text:'.'},{kind:1,text:'!'},{kind:0,text:'甲'}],0),{output:'punc!',end:1});
 assert.throws(()=>native.consume([],0));assert.throws(()=>native.map('a\0b'));
});
test('声学名称采用冒号strtok及原ASCII小写；重复项保留原序',()=>{
 const rows=parseNativeAcousticPhones(Buffer.from('ABC:12\r\npunc::88\r\nabc:13\r\n\r\n'));
 assert.deepEqual(rows,[{name:'abc',id:12},{name:'punc',id:88},{name:'abc',id:13}]);
 for(const text of ['bad','a:192','a:-1','a\0:2'])assert.throws(()=>parseNativeAcousticPhones(Buffer.from(text)));
});
