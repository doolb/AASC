/** 原句子语言接口的完整隔离元数据；仅保存方法RVA、数量/摘要及开关。 */
import fs from 'node:fs';import path from 'node:path';
import {hashNativeSentenceSpecialEntries} from './native_sentence_special_resource.mjs';
const invalid=()=>new Error('原句子语言接口参考无效或不完整');
const empty='cbf29ce484222325';
const methods=Object.freeze([0x1a820,0x1a810,0x1a7f0,0x1a900,0x1a800,0xd55d0,0xd55f0,0xd55e0,0x3ddd0,0xd5600,0xd5610,0xd5620,0x169a0]);
export function parseSentenceLanguageReference(raw){
 if(typeof raw!=='string'||raw.length>4096||!raw.endsWith('\n'))throw invalid();
 const lines=raw.replace(/\r\n/gu,'\n').slice(0,-1).split('\n'),header=/^methods=13 lists=12 brackets=([01]) phoneConfig=([01])$/u.exec(lines[0]);
 if(!header||lines.length!==26)throw invalid();
 const observed=Array.from({length:13},(_,index)=>{
  const record=/^(\d+) ([0-9a-f]{1,6})$/u.exec(lines[index+1]);if(!record||Number(record[1])!==index*8)throw invalid();
  const rva=parseInt(record[2],16);if(rva>=0x5b0000)throw invalid();return rva;
 });
 const lists=Array.from({length:12},(_,index)=>{
  const record=/^list (\d+) (\d+) ([a-f0-9]{16})$/u.exec(lines[index+14]);if(!record||Number(record[1])!==index*8)throw invalid();
  const count=Number(record[2]),hash=record[3];if(count>1024||count===0&&hash!==empty)throw invalid();return Object.freeze({count,hash});
 });
 return Object.freeze({methods:Object.freeze(observed),lists:Object.freeze(lists),groupBrackets:header[1]==='1',phoneConfigPresent:header[2]==='1'});
}
export function readSentenceLanguageReference(directory){
 const trace=JSON.parse(fs.readFileSync(path.join(directory,'capture-complete.json'),'utf8')).sentenceBreakTrace;
 if(!trace||trace.calls!==1||trace.saved!==1||trace.failed!==0)throw invalid();
 const file=path.join(directory,'sentence-language-reference.txt'),stat=fs.statSync(file);
 if(!stat.isFile()||stat.size<1||stat.size>4096)throw invalid();
 return parseSentenceLanguageReference(fs.readFileSync(file,'utf8'));
}
/** 只确认当前晓晓的已证实资源布局；其他非空词表必须另行恢复，不能猜groups索引。 */
export function assertNativeSentenceLanguageResource(reference,resource){
 if(!reference||JSON.stringify(reference.methods)!==JSON.stringify(methods)||reference.groupBrackets!==true||!Array.isArray(reference.lists)||reference.lists.length!==12||!resource||!Array.isArray(resource.groups)||resource.groups.length!==12||resource.groups.some((words,index)=>!Array.isArray(words)||words.length>1024||![9,11].includes(index)&&words.length!==0)||JSON.stringify(resource.entries)!==JSON.stringify(resource.groups[9])||JSON.stringify(resource.alternatives)!==JSON.stringify(resource.groups[11]))throw invalid();
 for(let index=0;index<12;index++){
  const words=index===11?resource.entries:index===10?resource.alternatives:[],list=reference.lists[index];
  if(!Array.isArray(words)||list.count!==words.length||list.hash!==hashNativeSentenceSpecialEntries(words))throw invalid();
 }
 return Object.freeze({groupBrackets:true,wordMode:false,phoneConfigPresent:reference.phoneConfigPresent,otherListsAbsent:true});
}
