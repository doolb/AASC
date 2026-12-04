/** 原词类别一级键探针完整性校验。 */
import fs from 'node:fs';
import path from 'node:path';
const invalid=()=>new Error('原词类别键参考无效或不完整');
export function readKindKeyReference(directory){
  const trace=JSON.parse(fs.readFileSync(path.join(directory,'capture-complete.json'),'utf8')).kindKeyTrace;
  if(!trace||trace.calls!==1||trace.saved!==1||trace.failed!==0)throw invalid();
  const file=path.join(directory,'kind-key-probe.txt'),stat=fs.statSync(file);
  if(!stat.isFile()||stat.size<1||stat.size>1024*1024)throw invalid();
  const raw=fs.readFileSync(file,'utf8');if(!raw.endsWith('\n'))throw invalid();
  const lines=raw.replace(/\r\n/gu,'\n').slice(0,-1).split('\n'),head=/^mode=(\d+) size=(\d+) keys=(\d+) cases=(\d+)$/u.exec(lines.shift());if(!head)throw invalid();
  const [mode,size,keys,cases]=head.slice(1).map(Number);
  if(![0,1].includes(mode)||size<20||size>4*1024*1024||keys<1||keys>1024||cases!==keys*3+2||lines.length!==cases)throw invalid();
  const results=lines.map((line,index)=>{const match=/^(\d+) (\d+) (-?\d+)$/u.exec(line);if(!match||Number(match[1])!==index)throw invalid();
    const status=Number(match[2]),result=Number(match[3]);if(![0,1].includes(status)||!Number.isInteger(result)||result < -1||result>=keys||(status===0)!==(result>=0))throw invalid();return result;});
  return {mode,size,keys,results};
}
