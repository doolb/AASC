/** 原句界人工边界与生命周期；不读取本机模型、DLL或参考结果。 */
import test from 'node:test';import assert from 'node:assert/strict';
import {createNativeSentenceScanner} from '../native_sentence_scanner.mjs';
import {createNativeSentenceAbbreviation} from '../native_sentence_abbreviation.mjs';
import {isNativeSentenceCrtDigit,isNativeSentenceCrtSpace,nativeSentenceCharacter} from '../native_sentence_character.mjs';
const options={language:2052,mode:0,groupBrackets:true,otherListsAbsent:true,special:{entries:[],alternatives:[]},abbreviation:createNativeSentenceAbbreviation({language:2052,otherListsAbsent:true,unicodeVowel:null})};
test('中文终止符与中文右引号遵循语言分支，不吞掉后续句子',()=>{
 const scanner=createNativeSentenceScanner(options);
 assert.deepEqual(scanner.scan('甲。乙'),{status:1,length:2,flag:1,scannerOffset:2,flag310:1,flag314:0});
 scanner.reset();assert.equal(scanner.scan('他说：“你好！”再见。').length,8);
 scanner.reset();assert.deepEqual(scanner.scan('甲\n乙'),{status:1,length:1,flag:1,scannerOffset:1,flag310:0,flag314:1});
});
test('预读快照保留原词元重读，空输入及后续调用可复用',()=>{
 const events=[],scanner=createNativeSentenceScanner({...options,onToken:token=>events.push(token)});
 assert.equal(scanner.scan('甲').length,1);assert.deepEqual(events.map(row=>[row.before,row.type]),[[0,3],[1,17],[1,17]]);
 scanner.reset();assert.equal(scanner.scan('').length,0);assert.equal(scanner.scan('甲！ 乙').length,2);
});
test('500前导空白提前返回保留内部偏移，reset只清内部结束标志',()=>{
 const scanner=createNativeSentenceScanner(options);scanner.scan('甲。乙');
 assert.deepEqual(scanner.scan(' '.repeat(500)+'乙'),{status:1,length:500,flag:0,scannerOffset:2,flag310:1,flag314:0});
 scanner.reset();assert.deepEqual(scanner.scan(' '.repeat(500)+'乙'),{status:1,length:500,flag:0,scannerOffset:2,flag310:0,flag314:0});
 assert.equal(scanner.scan('甲'.repeat(501)).length,500);
 assert.throws(()=>createNativeSentenceScanner({...options,language:1033}));assert.throws(()=>createNativeSentenceScanner({...options,otherListsAbsent:false}));assert.throws(()=>scanner.scan('x'.repeat(65537)));
});
test('原CRT导入与旧版数字/空白分类分开，不能互换',()=>{
 assert.ok(nativeSentenceCharacter(0xbe)&4);assert.equal(isNativeSentenceCrtDigit(0xbe),false);
 assert.equal(nativeSentenceCharacter(0x7c0)&4,0);assert.equal(isNativeSentenceCrtDigit(0x7c0),true);
 for(const code of [0xb2,0x0661,0xff11])assert.equal(isNativeSentenceCrtDigit(code),true);
 assert.equal(isNativeSentenceCrtSpace(0x85),true);assert.equal(isNativeSentenceCrtSpace(0x202f),true);assert.equal(isNativeSentenceCrtSpace(0xfeff),false);
});

test('连续扫描保留引号和括号语境，显式reset清空而不靠单句特判',()=>{
 for(const prefix of ['"','(']){
  const scanner=createNativeSentenceScanner(options);scanner.scan(prefix);assert.equal(scanner.scan('. .').length,3);
  scanner.reset();assert.equal(scanner.scan('. .').length,1);
 }
});
