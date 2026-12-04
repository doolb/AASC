/** 校验原句子词元追踪的样本顺序、切片、跨度和结束计数。 */
import fs from 'node:fs';
import path from 'node:path';
import {buildSentenceBreakSamples,encodeSentenceBreakSamples} from './sentence_break_samples.mjs';
const invalid=()=>new Error('原句子词元追踪无效或不完整');
export function readSentenceTokenReference(directory){
  const trace=JSON.parse(fs.readFileSync(path.join(directory,'capture-complete.json'),'utf8')).sentenceBreakTrace;
  if(!trace||trace.calls!==1||trace.saved!==1||trace.failed!==0)throw invalid();
  const samples=buildSentenceBreakSamples(),input=path.join(directory,'sentence-break-input.txt'),file=path.join(directory,'sentence-token-reference.txt');
  for(const name of [input,file]){const stat=fs.statSync(name);if(!stat.isFile()||stat.size<1||stat.size>16*1024*1024)throw invalid();}
  if(fs.readFileSync(input,'utf8')!==encodeSentenceBreakSamples(samples))throw invalid();
  const raw=fs.readFileSync(file,'utf8');if(!raw.endsWith('\n'))throw invalid();const lines=raw.replace(/\r\n/gu,'\n').slice(0,-1).split('\n');let cursor=0;
  if(lines[cursor++]!==`cases=${samples.length}`)throw invalid();
  const groups=samples.map((text,index)=>{
    if(lines[cursor++]!==`sample ${index}`)throw invalid();const events=[];
    while(lines[cursor]?.startsWith('token ')){
      const m=/^token (\d+) (\d+) (\d+) (\d+) (\d+) (\d+) (\d+) (\d+) (\d+) (\d+) (\d+) (\d+) (\d+)$/u.exec(lines[cursor++]);if(!m)throw invalid();
      const [sample,ordinal,offset,available,before,mode,status,type,start,length,attribute,flags,end]=m.slice(1).map(Number);
      if(sample!==index||ordinal!==events.length||events.length>=4096||offset>text.length||available>text.length-offset||before>available||start>available||length>available-start||end>available||
        ![mode,status,type,attribute,flags].every((value)=>Number.isInteger(value)&&value<=0xffffffff))throw invalid();
      events.push({offset,available,before,mode,status,type,start,length,attribute,flags,end});
    }
    if(!events.length||lines[cursor++]!==`end ${index} ${events.length}`)throw invalid();return events;
  });
  if(cursor!==lines.length)throw invalid();return groups;
}
