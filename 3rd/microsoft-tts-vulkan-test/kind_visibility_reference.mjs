/** 严格校验原辅助跳过函数的人工对照记录。 */
import fs from 'node:fs';
import path from 'node:path';
const invalid=()=>new Error('原辅助跳过参考无效或不完整');
export function readKindVisibilityReference(directory){
  const trace=JSON.parse(fs.readFileSync(path.join(directory,'capture-complete.json'),'utf8')).kindPriorTrace;
  if(!trace||trace.calls!==1||trace.saved!==1||trace.failed!==0)throw invalid();
  const file=path.join(directory,'kind-visibility-probe.txt'),stat=fs.statSync(file);
  if(!stat.isFile()||stat.size<1||stat.size>4096)throw invalid();
  const raw=fs.readFileSync(file,'utf8');if(!raw.endsWith('\n'))throw invalid();
  const lines=raw.replace(/\r\n/gu,'\n').slice(0,-1).split('\n');
  if(lines.shift()!=='cases=90'||lines.length!==90)throw invalid();
  return lines.map((line,index)=>{const m=/^(\d+) ([01])$/u.exec(line);if(!m||Number(m[1])!==index)throw invalid();return Number(m[2]);});
}
export function nativeKindVisibilitySample(index){
  if(!Number.isInteger(index)||index<0||index>=90)throw invalid();
  const n=index%5,pron=Math.floor(index/5)%3,k=Math.floor(index/15)%3,normal=Math.floor(index/45);
  return {kind:[0,1,4][k],normalSkip:normal,sourceSpanNodes:n,pronNonempty:pron===2?1:0};
}
