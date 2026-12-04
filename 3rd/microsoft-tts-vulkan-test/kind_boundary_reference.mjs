/** 校验原类别来源边界人工参考。 */
import fs from 'node:fs';
import path from 'node:path';
import {kindBoundaryCount} from './kind_boundary_samples.mjs';
const invalid=()=>new Error('原类别来源边界参考无效或不完整');
export function readKindBoundaryReference(directory){
  const trace=JSON.parse(fs.readFileSync(path.join(directory,'capture-complete.json'),'utf8')).kindBoundaryTrace;
  if(!trace||trace.calls!==1||trace.saved!==1||trace.failed!==0)throw invalid();
  const file=path.join(directory,'kind-boundary-probe.txt'),stat=fs.statSync(file);if(!stat.isFile()||stat.size<1||stat.size>1024*1024)throw invalid();
  const raw=fs.readFileSync(file,'utf8');if(!raw.endsWith('\n'))throw invalid();const lines=raw.replace(/\r\n/gu,'\n').slice(0,-1).split('\n');
  if(lines.shift()!==`cases=${kindBoundaryCount}`||lines.length!==kindBoundaryCount)throw invalid();
  return lines.map((line,index)=>{const m=/^(\d+) ([01])$/u.exec(line);if(!m||Number(m[1])!==index)throw invalid();return Number(m[2]);});
}
