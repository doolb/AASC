import {test} from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {parseSentenceLanguageReference as parse,readSentenceLanguageReference as read,assertNativeSentenceLanguageResource as verify} from '../sentence_language_reference.mjs';
import {hashNativeSentenceSpecialEntries as hash} from '../native_sentence_special_resource.mjs';
const methods=[0x1a820,0x1a810,0x1a7f0,0x1a900,0x1a800,0xd55d0,0xd55f0,0xd55e0,0x3ddd0,0xd5600,0xd5610,0xd5620,0x169a0];
const resource=()=>{const groups=Array.from({length:12},()=>[]);groups[9]=['A'];groups[11]=['x'];return {groups,entries:groups[9],alternatives:groups[11]};};
function raw(){const r=resource();return 'methods=13 lists=12 brackets=1 phoneConfig=0\n'+methods.map((rva,index)=>`${index*8} ${rva.toString(16)}`).join('\n')+'\n'+Array.from({length:12},(_,index)=>{const words=index===11?r.entries:index===10?r.alternatives:[];return `list ${index*8} ${words.length} ${hash(words)}`;}).join('\n')+'\n';}
test('语言接口元数据保留原方法、特殊词布局及空词表约束',()=>{
 const r=parse(raw());assert.deepEqual(verify(r,resource()),{groupBrackets:true,wordMode:false,phoneConfigPresent:false,otherListsAbsent:true});
 assert.equal(verify(parse(raw().replace('phoneConfig=0','phoneConfig=1')),resource()).phoneConfigPresent,true);
});
test('语言参考必须关联完整结束清单，旧文件不能掩盖采集失败',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'aasc-sentence-language-'));
 try{
  const manifest=path.join(dir,'capture-complete.json'),file=path.join(dir,'sentence-language-reference.txt');fs.writeFileSync(file,raw());
  for(const trace of [{calls:1,saved:0,failed:0},{calls:1,saved:1,failed:1},{calls:0,saved:0,failed:0}]){fs.writeFileSync(manifest,JSON.stringify({sentenceBreakTrace:trace}));assert.throws(()=>read(dir));}
  fs.writeFileSync(manifest,JSON.stringify({sentenceBreakTrace:{calls:1,saved:1,failed:0}}));assert.deepEqual(read(dir),parse(raw()));
  fs.writeFileSync(file,'x'.repeat(4097));assert.throws(()=>read(dir));
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('方法/数量/摘要/末尾或其他非空资源不允许被忽略',()=>{
 const text=raw();for(const value of [text.slice(0,-1),text+'\n',text.replace('0 1a820','8 1a820'),text.replace('list 0 0','list 0 1025'),text.replace('cbf29ce484222325','0000000000000000')])assert.throws(()=>parse(value));
 assert.throws(()=>verify(parse(text.replace('1a820','1a821')),resource()));
 const other=resource();other.groups[0]=['未知'];assert.throws(()=>verify(parse(text),other));
 assert.throws(()=>verify(parse(text.replace('brackets=1','brackets=0')),resource()));
});
