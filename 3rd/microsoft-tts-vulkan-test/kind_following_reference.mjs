/** 原句段后续词选择参考的人工样本与完整性校验。 */
import fs from 'node:fs';
import path from 'node:path';
export const kindFollowingCount=116640;
const invalid=()=>new Error('原句段后续词参考无效或不完整');
export function nativeKindFollowingSample(index){
  if(!Number.isInteger(index)||index<0||index>=kindFollowingCount)throw invalid();
  const current=index%5,seq=Math.floor(index/5)%7776,mode=Math.floor(index/(5*7776));let value=seq;
  const words=Array.from({length:5},(_,i)=>{const state=value%6;value=Math.floor(value/6);return {kind:[0,1,4][Math.floor(state/2)],subtype:Math.floor(state/2)===1?(state%2?4:1):8,secondarySkip:state%2,groupFirst:mode===1&&(i===1||i===2)?1:mode===2?(i<=2?0:3):-1,text:'词',tag:0};});
  return {words,current};
}
export function readKindFollowingReference(directory){
  const trace=JSON.parse(fs.readFileSync(path.join(directory,'capture-complete.json'),'utf8')).kindPriorTrace;
  if(!trace||trace.calls!==1||trace.saved!==1||trace.failed!==0)throw invalid();
  const file=path.join(directory,'kind-following-probe.txt'),stat=fs.statSync(file);if(!stat.isFile()||stat.size<1||stat.size>4*1024*1024)throw invalid();
  const raw=fs.readFileSync(file,'utf8');if(!raw.endsWith('\n'))throw invalid();const lines=raw.replace(/\r\n/gu,'\n').slice(0,-1).split('\n');
  if(lines.shift()!==`cases=${kindFollowingCount}`||lines.length!==kindFollowingCount)throw invalid();
  return lines.map((line,index)=>{const m=/^(\d+) (-?\d+)$/u.exec(line);if(!m||Number(m[1])!==index)throw invalid();const result=Number(m[2]);if(result < -1||result>4)throw invalid();return result<0?null:result;});
}
