/** 原边界赋值阶段的前后字段与完整性校验。 */
import fs from 'node:fs';
import path from 'node:path';
const invalid=()=>new Error('原边界阶段参考无效或不完整');
export function readBoundaryChainReference(directory){
  const trace=JSON.parse(fs.readFileSync(path.join(directory,'capture-complete.json'),'utf8')).boundaryChainTrace;
  if(!trace||!Number.isInteger(trace.calls)||trace.calls<1||trace.calls>64||trace.saved!==trace.calls||trace.failed!==0)throw invalid();
  return Array.from({length:trace.calls},(_,index)=>{
    const file=path.join(directory,`boundary-chain-${index+1}.txt`),stat=fs.statSync(file);
    if(!stat.isFile()||stat.size<1||stat.size>1024*1024)throw invalid();
    const text=fs.readFileSync(file,'utf8');if(!text.endsWith('\n'))throw invalid();
    const lines=text.replace(/\r\n/gu,'\n').slice(0,-1).split('\n'),head=/^language=(\d+) status=(-?\d+) count=(\d+)$/u.exec(lines.shift());
    if(!head)throw invalid();const language=Number(head[1]),status=Number(head[2]),count=Number(head[3]);
    if(language>0xffff||count<1||count>1024||lines.length!==count*2)throw invalid();
    const words=lines.map((line)=>{
      const fields=line.split(' ');if(fields.length!==6||fields.some((field)=>!/^\d+$/u.test(field)||Number(field)>0xffffffff))throw invalid();
      const [kind,pronNonempty,marker,boundary,boundaryLocked,strength]=fields.map(Number);if(pronNonempty>1)throw invalid();
      return {kind,pronNonempty,marker,boundary,boundaryLocked,strength};
    });
    return {language,status,before:words.slice(0,count),after:words.slice(count)};
  });
}
