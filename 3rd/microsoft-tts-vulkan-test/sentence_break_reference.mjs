/** 校验原句子切分人工参考的完整性及数值范围。 */
import fs from 'node:fs';
import path from 'node:path';
import {buildSentenceBreakSamples,encodeSentenceBreakSamples} from './sentence_break_samples.mjs';
const invalid=()=>new Error('原句子切分参考无效或不完整');
export function readSentenceBreakReference(directory){
  const trace=JSON.parse(fs.readFileSync(path.join(directory,'capture-complete.json'),'utf8')).sentenceBreakTrace;
  if(!trace||trace.calls!==1||trace.saved!==1||trace.failed!==0)throw invalid();
  const file=path.join(directory,'sentence-break-reference.txt'),stat=fs.statSync(file);if(!stat.isFile()||stat.size<1||stat.size>4*1024*1024)throw invalid();
  const raw=fs.readFileSync(file,'utf8');if(!raw.endsWith('\n'))throw invalid();const lines=raw.replace(/\r\n/gu,'\n').slice(0,-1).split('\n'),samples=buildSentenceBreakSamples();
  if(lines.shift()!==`cases=${samples.length}`||lines.length!==samples.length)throw invalid();
  const input=path.join(directory,'sentence-break-input.txt'),inputStat=fs.statSync(input);
  if(!inputStat.isFile()||inputStat.size<1||inputStat.size>16*1024*1024||fs.readFileSync(input,'utf8')!==encodeSentenceBreakSamples(samples))throw invalid();
  return lines.map((line,index)=>{
    const m=/^(\d+) (-?\d+) (\d+) (\d+) (\d+) (\d+) (\d+)$/u.exec(line);if(!m||Number(m[1])!==index)throw invalid();
    const [status,length,flag,scannerOffset,flag310,flag314]=m.slice(2).map(Number);
    if(status!==1||length>samples[index].length||![0,1].includes(flag)||scannerOffset>samples[index].length||flag310>0xffffffff||flag314>0xffffffff)throw invalid();
    return {status,length,flag,scannerOffset,flag310,flag314};
  });
}
