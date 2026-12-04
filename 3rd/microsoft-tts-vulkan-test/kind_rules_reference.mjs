/** 校验原类别候选规则人工参考的完整性和顺序。 */
import fs from 'node:fs';
import path from 'node:path';
const invalid=()=>new Error('原类别规则参考无效或不完整');
export function readKindRulesReference(directory){
  const trace=JSON.parse(fs.readFileSync(path.join(directory,'capture-complete.json'),'utf8')).kindRulesTrace;
  if(!trace||trace.calls!==1||trace.saved!==1||trace.failed!==0)throw invalid();
  const file=path.join(directory,'kind-rules-probe.txt'),stat=fs.statSync(file);if(!stat.isFile()||stat.size<1||stat.size>4*1024*1024)throw invalid();
  const raw=fs.readFileSync(file,'utf8');if(!raw.endsWith('\n'))throw invalid();
  const lines=raw.replace(/\r\n/gu,'\n').slice(0,-1).split('\n'),head=/^mode=(\d+) size=(\d+) keys=(\d+) cases=(\d+)$/u.exec(lines.shift());if(!head)throw invalid();
  const [mode,size,keys,cases]=head.slice(1).map(Number);
  if(![0,1].includes(mode)||size<20||size>4*1024*1024||keys<1||keys>1024||cases<keys*2||cases>100000||lines.length!==cases)throw invalid();
  let current=-1,previous=-1;
  const results=lines.map((line)=>{
    const m=/^(\d+) (\d+) (-?\d+) (\d+) (\d+)$/u.exec(line);if(!m)throw invalid();
    const [key,variant,index,status,value]=m.slice(1).map(Number);
    if(key===current+1){if(variant!==0)throw invalid();current=key;previous=0;}
    else if(key===current&&variant===previous+1)previous=variant;else throw invalid();
    if(key>=keys||index < -1||index>65535||![0,1].includes(status)||value>0xffffffff||(index<0?status!==1||value!==0:status!==0))throw invalid();
    return {key,variant,index,value};
  });
  if(current!==keys-1)throw invalid();return {mode,size,keys,results};
}
