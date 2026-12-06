/** 外层专项的连续/reset双路完整参考；不向运行时提供规则。 */
import fs from 'node:fs';import path from 'node:path';
import {readSentenceLanguageReference} from './sentence_language_reference.mjs';
import {encodeSentenceBreakSamples} from './sentence_break_samples.mjs';
const invalid=()=>new Error('原句界专项参考无效或不完整');
export function parseSentenceScannerReference(raw,count){
 if(!Number.isInteger(count)||count<1||count>250000||typeof raw!=='string'||raw.length>16*1024*1024||!raw.endsWith('\n'))throw invalid();
 const lines=raw.replace(/\r\n/gu,'\n').slice(0,-1).split('\n');
 if(lines.length!==count*2+1||lines[0]!==`cases=${count} variants=2`)throw invalid();
 return Object.freeze(Array.from({length:2},(_,variant)=>Object.freeze(Array.from({length:count},(_,index)=>{
  const line=lines[variant*count+index+1];if(!/^\d+(?: \d+){7}$/u.test(line))throw invalid();
  const [reset,ordinal,status,length,flag,scannerOffset,flag310,flag314]=line.split(' ').map(Number);
  if(reset!==variant||ordinal!==index||status!==1||length>500||flag>1||scannerOffset>65536||flag310>1||flag314>1)throw invalid();
  return Object.freeze({status,length,flag,scannerOffset,flag310,flag314});
 }))));
}
export function readSentenceScannerReference(directory,samples){
 if(!readSentenceLanguageReference(directory).phoneConfigPresent)throw invalid();
 const read=(name)=>{const file=path.join(directory,name),stat=fs.statSync(file);if(!stat.isFile()||stat.size>16*1024*1024)throw invalid();return fs.readFileSync(file,'utf8');};
 if(read('sentence-scanner-input.txt')!==encodeSentenceBreakSamples(samples))throw invalid();
 return parseSentenceScannerReference(read('sentence-scanner-live-reference.txt'),samples.length);
}
export function readSentenceScannerStackReference(directory,count){
 if(!readSentenceLanguageReference(directory).phoneConfigPresent||!Number.isInteger(count)||count<1||count>250000)throw invalid();
 const file=path.join(directory,'sentence-scanner-stack-reference.txt'),stat=fs.statSync(file);if(!stat.isFile()||stat.size>16*1024*1024)throw invalid();
 const raw=fs.readFileSync(file,'utf8');if(!raw.endsWith('\n'))throw invalid();const lines=raw.replace(/\r\n/gu,'\n').slice(0,-1).split('\n');
 if(lines.length!==count*2+1||lines[0]!==`cases=${count} variants=2`)throw invalid();
 return Array.from({length:2},(_,reset)=>Array.from({length:count},(_,index)=>{
  const match=/^(\d+) (\d+) ([01]) (-?\d+) ([01]) (-?\d+)$/u.exec(lines[reset*count+index+1]);if(!match)throw invalid();
  const [variant,ordinal,beforeFailed,beforeTop,afterFailed,afterTop]=match.slice(1).map(Number);
  if(variant!==reset||ordinal!==index||beforeTop< -1||beforeTop>50||afterTop< -1||afterTop>50)throw invalid();
  return [{stage:'begin',failed:beforeFailed,top:beforeTop},{stage:'end',failed:afterFailed,top:afterTop}];
 }));
}
