import {test} from 'node:test';import assert from 'node:assert/strict';import {projectNativeSentenceTokenMachine as scan} from '../native_sentence_token_machine.mjs';
import {createNativeSentenceAbbreviation} from '../native_sentence_abbreviation.mjs';
const special={entries:[],alternatives:[]},run=(text,index=0,options={})=>scan(text,index,{special,...options});
test('原入口保持EOF/NUL/代理对/500位置的不同光标行为',()=>{
 assert.deepEqual(run('',0),{status:0,type:17,start:0,length:0,attribute:0,flags:0,end:0});
 assert.deepEqual(run('\0'),{status:0,type:15,start:0,length:1,attribute:0,flags:0,end:0});
 assert.deepEqual(run('😀A'),{status:0,type:3,start:0,length:2,attribute:0,flags:0,end:2});
 assert.deepEqual(run('a'.repeat(501),500),{status:0,type:15,start:500,length:0,attribute:0,flags:1,end:500});
 assert.equal(run('a'.repeat(501)).flags,1);assert.equal(run('a'.repeat(501)).end,500);
 assert.throws(()=>run('A',2));assert.throws(()=>run('A',0,{mode:16}));
});
test('新行组合和原括号配置使用实际码元，空白分组在新行前停下',()=>{
 assert.equal(run('\r\nA').length,2);assert.equal(run('\u008d\rA').length,2);assert.equal(run('\n\nA').length,1);
 assert.equal(run(' \t\u200b\nA').length,3);assert.equal(run('（A',0,{groupBrackets:true}).type,10);
 assert.equal(run('」',0,{groupBrackets:true}).attribute,16);assert.equal(run('“',0,{groupBrackets:true}).type,10);
 assert.equal(run('“').type,13);assert.equal(run('§').attribute,128);
});
test('点串区分相邻重复与带空格形式，不能用全部标点长度替代回退位置',()=>{
 for(const [text,length,type] of [['.',1,12],['..',2,12],['...',3,8],['....',3,8],['. .',1,12],['. . .',5,9],['. . . .',5,9]]){const token=run(text);assert.equal(token.length,length);assert.equal(token.end,length);assert.equal(token.type,type);}
});
test('普通字和数字保留上下文大小写观察优先级，复杂词内状态仍拒绝',()=>{
 const caseState={upper:0,lower:0};assert.equal(run('ǅ',0,{caseState}).attribute,1);assert.deepEqual(caseState,{upper:1,lower:0});
 assert.equal(run('ǅǅ',0,{caseState}).attribute,1);assert.deepEqual(caseState,{upper:1,lower:1});
 assert.equal(run('甲乙。').length,2);assert.equal(run('12A').attribute,3);assert.equal(run('x__').length,1);
 assert.throws(()=>run('Dr. Smith'),{code:'NATIVE_SENTENCE_MACHINE_UNCOVERED'});
});
test('数字分隔符状态独立保持回退、末尾点号和转入字母的状态',()=>{
 for(const [text,length,type,status,attribute]of [['12.3',4,3,1,2],['12,34',5,3,1,2],['12:',2,3,0,2],['12-',2,3,0,2],['12.',3,4,1,2],['12..',4,4,1,2],['12A',3,3,0,3]]){
  const result=run(text);assert.equal(result.length,length);assert.equal(result.type,type);assert.equal(result.status,status);assert.equal(result.attribute,attribute);
 }
});
test('实际空额外词表下缩写、撇号重启和回退保持不同类型与属性',()=>{
 const abbreviation=createNativeSentenceAbbreviation({otherListsAbsent:true,language:2052,unicodeVowel:null}),options={abbreviation,otherListsAbsent:true};
 for(const [text,length,type,status,attribute] of [['A.B.',4,5,0,9],["don't",5,3,3,5],["12'34",5,3,1,2],["a'b.cd",6,3,3,5],["a.b'c.",3,3,1,1],['A.B.-cd.',7,3,1,9],['12_',2,3,0,3]]){
  const token=run(text,0,options);assert.deepEqual(token,{status,type,start:0,length,attribute,flags:0,end:length});
 }
 assert.throws(()=>run('A.B.',0,{abbreviation}),{code:'NATIVE_SENTENCE_MACHINE_UNCOVERED'});
});
test('词内括号候选只保留命中的字母后缀，预读大小写仍影响观察状态',()=>{
 const abbreviation=createNativeSentenceAbbreviation({otherListsAbsent:true,language:2052,unicodeVowel:null}),options={abbreviation,otherListsAbsent:true,special:{entries:[],alternatives:['s']}};
 assert.equal(run('abc(s)',0,options).length,6);assert.equal(run('abc(x)',0,options).length,3);assert.equal(run('abc(1)',0,options).length,3);
 const caseState={upper:0,lower:0};assert.equal(run('abc(X)',0,{...options,caseState}).length,3);assert.deepEqual(caseState,{upper:1,lower:1});
});
