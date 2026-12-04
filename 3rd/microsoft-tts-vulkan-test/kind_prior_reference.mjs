/** 校验原类别前词选择人工参考。 */
import fs from 'node:fs';
import path from 'node:path';
import {kindPriorCount} from './kind_prior_samples.mjs';
const invalid=()=>new Error('原类别前词参考无效或不完整');
export function readKindPriorReference(directory){
  const trace=JSON.parse(fs.readFileSync(path.join(directory,'capture-complete.json'),'utf8')).kindPriorTrace;
  if(!trace||trace.calls!==1||trace.saved!==1||trace.failed!==0)throw invalid();
  const file=path.join(directory,'kind-prior-probe.txt'),stat=fs.statSync(file);if(!stat.isFile()||stat.size<1||stat.size>4*1024*1024)throw invalid();
  const raw=fs.readFileSync(file,'utf8');if(!raw.endsWith('\n'))throw invalid();const lines=raw.replace(/\r\n/gu,'\n').slice(0,-1).split('\n');
  if(lines.shift()!==`cases=${kindPriorCount}`||lines.length!==kindPriorCount)throw invalid();
  return lines.map((line,index)=>{const m=/^(\d+) (-?\d+) (-?\d+)$/u.exec(line);if(!m||Number(m[1])!==index)throw invalid();const first=Number(m[2]),second=Number(m[3]);if(first < -1||first>4||second < -1||second>4)throw invalid();return {first:first<0?null:first,second:second<0?null:second};});
}
