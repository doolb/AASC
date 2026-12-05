/** 校验隔离参考的复合词提供器方法与原调用状态。 */
import fs from 'node:fs';import path from 'node:path';
const invalid=()=>new Error('原复合词上下文参考无效或不完整');
export function parseCompoundContext(raw){
  if(typeof raw!=='string'||raw.length>16384||!raw.endsWith('\n'))throw invalid();
  const lines=raw.replace(/\r\n/gu,'\n').slice(0,-1).split('\n');if(lines.length!==2)throw invalid();
  const head=/^status=(-?\d+) text=([0-9a-f]+)$/u.exec(lines[0]),methods=/^methods((?: -?\d+){13})$/u.exec(lines[1]);
  if(!head||!methods||head[2].length%4||head[2].length>4092)throw invalid();
  const status=Number(head[1]),offsets=methods[1].trim().split(' ').map(Number);let text='';
  for(let i=0;i<head[2].length;i+=4){const code=parseInt(head[2].slice(i,i+4),16);if(!code)throw invalid();text+=String.fromCharCode(code);}
  if(!Number.isSafeInteger(status)||!text.length||offsets.length!==13||offsets.some((offset)=>!Number.isInteger(offset)||offset< -1||offset>=0x5b0000))throw invalid();
  return {status,text,methods:offsets};
}
export function readCompoundContextReference(directory){
  const trace=JSON.parse(fs.readFileSync(path.join(directory,'capture-complete.json'),'utf8')).compoundContextTrace;
  if(!trace||!Number.isInteger(trace.calls)||trace.calls<1||trace.calls>1024||trace.saved!==trace.calls||trace.failed!==0)throw invalid();
  const files=fs.readdirSync(directory).filter((name)=>/^compound-context-\d+\.txt$/u.test(name));if(files.length!==trace.calls)throw invalid();
  return Array.from({length:trace.calls},(_,i)=>{const file=path.join(directory,`compound-context-${i+1}.txt`),stat=fs.statSync(file);if(!stat.isFile()||stat.size<1||stat.size>16384)throw invalid();return parseCompoundContext(fs.readFileSync(file,'utf8'));});
}
