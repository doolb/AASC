/** 原声学标点采集完整性保护，不依赖模型或授权。 */
import test from'node:test';import assert from'node:assert/strict';import fs from'node:fs';import os from'node:os';import path from'node:path';
import{parseAcousticPunctuationReference,parseAcousticGroupReference,readAcousticPunctuationReference}from'../acoustic_punctuation_reference.mjs';
const mapping='status=0 count=2 priority=1\n002e 00700075006e0063002e\n0 1 002e 00700075006e0063002e\n1 3 002e 00700075006e0063002c\ncomplete=2\n';
const group='count=3\n0 0 002e\n1 1 0021\n2 0 7532\nstatus=0 after=1 output=00700075006e00630021\ncomplete=3\n';
test('保留有序重复映射及实际消费游标，不把重复键去重',()=>{
 const result=parseAcousticPunctuationReference(mapping);assert.equal(result.table.length,2);assert.equal(result.table[0].input,result.table[1].input);assert.notEqual(result.table[0].output,result.table[1].output);
 const consumed=parseAcousticGroupReference(group);assert.equal(consumed.after,1);assert.equal(consumed.words[2].text,'甲');assert.equal(consumed.output,'punc!');
 for(const raw of [mapping.slice(0,-1),mapping.replace('count=2','count=1'),mapping.replace('1 3','0 3'),mapping.replace('002e ','0000 ')])assert.throws(()=>parseAcousticPunctuationReference(raw));
 for(const raw of [group.replace('after=1','after=3'),group.replace('complete=3','complete=2'),group.replace('1 1','1 9')])assert.throws(()=>parseAcousticGroupReference(raw));
});
test('原映射MISS可为空，实际零调用仅显式允许且不能残留文件',()=>{
 assert.deepEqual(parseAcousticPunctuationReference('status=0 count=0 priority=99\n0022 -\ncomplete=0\n').table,[]);
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'tts-acoustic-punc-reference-'));
 try{
  const manifest={version:1,acousticPunctuationTrace:{calls:0,saved:0,failed:0},acousticGroupTrace:{calls:0,saved:0,failed:0}},file=path.join(directory,'capture-complete.json');
  fs.writeFileSync(file,JSON.stringify(manifest));assert.throws(()=>readAcousticPunctuationReference(directory));assert.deepEqual(readAcousticPunctuationReference(directory,{allowEmpty:true}),{mappings:[],groups:[]});
  fs.writeFileSync(path.join(directory,'acoustic-punctuation-1.txt'),mapping);assert.throws(()=>readAcousticPunctuationReference(directory,{allowEmpty:true}));
  manifest.acousticPunctuationTrace={calls:1,saved:1,failed:0};manifest.acousticGroupTrace={calls:1,saved:1,failed:0};fs.writeFileSync(file,JSON.stringify(manifest));assert.throws(()=>readAcousticPunctuationReference(directory));
  fs.writeFileSync(path.join(directory,'acoustic-group-1.txt'),group);assert.equal(readAcousticPunctuationReference(directory).groups.length,1);
  manifest.acousticGroupTrace.failed=1;fs.writeFileSync(file,JSON.stringify(manifest));assert.throws(()=>readAcousticPunctuationReference(directory));
 }finally{fs.rmSync(directory,{recursive:true,force:true});}
});

test('声学词表必须关联每次映射，缺尾表或表内容漂移不能计为通过',async()=>{
 const{readAcousticPhonesReference}=await import('../acoustic_punctuation_reference.mjs'),directory=fs.mkdtempSync(path.join(os.tmpdir(),'tts-acoustic-phone-reference-'));
 try{
  fs.writeFileSync(path.join(directory,'capture-complete.json'),JSON.stringify({version:1,acousticPunctuationTrace:{calls:2,saved:2,failed:0}}));
  const table='count=1\n0 88 00700075006e0063\ncomplete=1\n';fs.writeFileSync(path.join(directory,'acoustic-phones-1.txt'),table);assert.throws(()=>readAcousticPhonesReference(directory));
  fs.writeFileSync(path.join(directory,'acoustic-phones-2.txt'),table);assert.deepEqual(readAcousticPhonesReference(directory),[{name:'punc',id:88}]);
  for(const invalid of [table.replace('88','192'),table.replace('complete=1','complete=0'),table.replace('00700075006e0063','-'),table.replace('88','89')]){
   fs.writeFileSync(path.join(directory,'acoustic-phones-2.txt'),invalid);assert.throws(()=>readAcousticPhonesReference(directory));
  }
 }finally{fs.rmSync(directory,{recursive:true,force:true});}
});
