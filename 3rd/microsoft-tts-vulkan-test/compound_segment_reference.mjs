/** 读取原复合词分解的受限片段链及完整性清单。 */
import fs from 'node:fs';import path from 'node:path';
const invalid=()=>new Error('原复合词片段参考无效或不完整');
const decode=(hex,limit)=>{
  if(typeof hex!=='string'||!hex.length||hex.length%4||hex.length>limit*4||!/^[0-9a-f]+$/u.test(hex))throw invalid();
  let text='';for(let i=0;i<hex.length;i+=4){const code=parseInt(hex.slice(i,i+4),16);if(!code)throw invalid();text+=String.fromCharCode(code);}return text;
};
export function parseCompoundSegment(raw){
  if(typeof raw!=='string'||raw.length>512*1024||!raw.endsWith('\n'))throw invalid();
  const lines=raw.replace(/\r\n/gu,'\n').slice(0,-1).split('\n'),head=/^status=(-?\d+) count=(\d+) text=([0-9a-f]+)$/u.exec(lines.shift());
  if(!head)throw invalid();const status=Number(head[1]),count=Number(head[2]),text=decode(head[3],1023);
  if(!Number.isSafeInteger(status)||!Number.isInteger(count)||count>128||lines.length!==count||(status===0)!==(count>0))throw invalid();
  const parts=lines.map((line)=>{const m=/^part=([0-9a-f]+)$/u.exec(line);if(!m)throw invalid();return decode(m[1],511);});
  return {status,text,parts};
}
export function readCompoundSegmentReference(directory){
  const trace=JSON.parse(fs.readFileSync(path.join(directory,'capture-complete.json'),'utf8')).compoundSegmentTrace;
  if(!trace||!Number.isInteger(trace.calls)||trace.calls<1||trace.calls>1024||trace.saved!==trace.calls||trace.failed!==0)throw invalid();
  const files=fs.readdirSync(directory).filter((name)=>/^compound-segment-\d+\.txt$/u.test(name));if(files.length!==trace.calls)throw invalid();
  return Array.from({length:trace.calls},(_,i)=>{const file=path.join(directory,`compound-segment-${i+1}.txt`),stat=fs.statSync(file);if(!stat.isFile()||stat.size<1||stat.size>512*1024)throw invalid();return parseCompoundSegment(fs.readFileSync(file,'utf8'));});
}
