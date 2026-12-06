/** 实际语言配置的有界词内人工批次；拒绝半批次和输入漂移。 */
import fs from 'node:fs';import path from 'node:path';
import {readSentenceLanguageReference} from './sentence_language_reference.mjs';
import {encodeSentenceAbbreviationSamples} from './sentence_abbreviation_samples.mjs';
const invalid=()=>new Error('原词内专项参考无效或不完整');
export function parseSentenceWordReference(raw,count){
 if(!Number.isInteger(count)||count<1||count>200000||typeof raw!=='string'||raw.length>8*1024*1024||!raw.endsWith('\n'))throw invalid();
 const lines=raw.replace(/\r\n/gu,'\n').slice(0,-1).split('\n');
 if(lines.length!==count+1||lines[0]!==`cases=${count}`)throw invalid();
 return Object.freeze(lines.slice(1).map((line,index)=>{
  if(!/^\d+(?: \d+){9}$/u.test(line))throw invalid();
  const [ordinal,status,type,start,length,attribute,flags,end,upper,lower]=line.split(' ').map(Number);
  if(ordinal!==index||status>3||type>32||start>500||length>500||end>500||attribute>255||flags>1||upper>1||lower>1)throw invalid();
  return Object.freeze({status,type,start,length,attribute,flags,end,upper,lower});
 }));
}
export function readSentenceWordReference(directory,words){
 if(!readSentenceLanguageReference(directory).phoneConfigPresent)throw invalid();
 const read=(name,max)=>{const file=path.join(directory,name),stat=fs.statSync(file);if(!stat.isFile()||stat.size>max)throw invalid();return fs.readFileSync(file,'utf8');};
 if(read('sentence-word-input.txt',8*1024*1024)!==encodeSentenceAbbreviationSamples(words))throw invalid();
 return parseSentenceWordReference(read('sentence-word-live-reference.txt',8*1024*1024),words.length);
}
