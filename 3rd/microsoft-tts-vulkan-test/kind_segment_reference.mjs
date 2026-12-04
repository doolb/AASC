/** 校验原类别句段起点人工参考。 */
import fs from 'node:fs';
import path from 'node:path';
import {kindSegmentCount} from './kind_segment_samples.mjs';
const invalid=()=>new Error('原类别句段参考无效或不完整');
export function readKindSegmentReference(directory){
  const trace=JSON.parse(fs.readFileSync(path.join(directory,'capture-complete.json'),'utf8')).kindSegmentTrace;
  if(!trace||trace.calls!==1||trace.saved!==1||trace.failed!==0)throw invalid();
  const file=path.join(directory,'kind-segment-probe.txt'),stat=fs.statSync(file);if(!stat.isFile()||stat.size<1||stat.size>8*1024*1024)throw invalid();
  const raw=fs.readFileSync(file,'utf8');if(!raw.endsWith('\n'))throw invalid();const lines=raw.replace(/\r\n/gu,'\n').slice(0,-1).split('\n');
  if(lines.shift()!==`cases=${kindSegmentCount}`||lines.length!==kindSegmentCount)throw invalid();
  return lines.map((line,index)=>{const m=/^(\d+) (-?\d+)$/u.exec(line);if(!m||Number(m[1])!==index)throw invalid();const result=Number(m[2]);if(!Number.isInteger(result)||result < -1||result>4)throw invalid();return result;});
}
