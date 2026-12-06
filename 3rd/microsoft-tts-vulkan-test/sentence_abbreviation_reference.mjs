/** 真实配置的原缩写批次，只接受完整清单及同一组人工输入。 */
import fs from 'node:fs';import path from 'node:path';
import {readSentenceLanguageReference} from './sentence_language_reference.mjs';
import {encodeSentenceAbbreviationSamples} from './sentence_abbreviation_samples.mjs';
const invalid=()=>new Error('原真实配置缩写参考无效或不完整');
export function parseSentenceAbbreviationReference(raw,count){
 if(!Number.isInteger(count)||count<1||count>200000||typeof raw!=='string'||raw.length>4*1024*1024||!raw.endsWith('\n'))throw invalid();
 const lines=raw.replace(/\r\n/gu,'\n').slice(0,-1).split('\n');
 if(lines.length!==count+1||lines[0]!==`cases=${count}`)throw invalid();
 return Object.freeze(lines.slice(1).map((line,index)=>{
  const match=/^(\d+) ([01]) ([01])$/u.exec(line);if(!match||Number(match[1])!==index)throw invalid();
  return Object.freeze({matched:match[2]==='1',caps:match[3]==='1'});
 }));
}
export function readSentenceAbbreviationReference(directory,words){
 if(!readSentenceLanguageReference(directory).phoneConfigPresent)throw invalid();
 const read=(name,max)=>{const file=path.join(directory,name),stat=fs.statSync(file);if(!stat.isFile()||stat.size>max)throw invalid();return fs.readFileSync(file,'utf8');};
 if(read('sentence-abbreviation-input.txt',8*1024*1024)!==encodeSentenceAbbreviationSamples(words))throw invalid();
 return parseSentenceAbbreviationReference(read('sentence-abbreviation-live-reference.txt',4*1024*1024),words.length);
}
