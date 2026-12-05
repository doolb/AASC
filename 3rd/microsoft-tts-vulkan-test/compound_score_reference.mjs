/** 校验原复合词评分查询；数值只用于同次隔离参考。 */
import fs from 'node:fs';import path from 'node:path';
const invalid=()=>new Error('原复合词评分参考无效或不完整');
export function parseCompoundScore(raw){
  if(typeof raw!=='string'||raw.length>8192)throw invalid();
  const m=/^status=(-?\d+) caller=(\d+) count=(\d+) maximum=(\d+) score=([0-9a-f]{16}) text=([0-9a-f]+)\r?\n$/u.exec(raw);if(!m||m[6].length%4||m[6].length>2000)throw invalid();
  const status=Number(m[1]),caller=Number(m[2]),count=Number(m[3]),maximum=Number(m[4]);
  if(!Number.isSafeInteger(status)||![0x21d635,0x21a950].includes(caller)||![count,maximum].every((n)=>Number.isInteger(n)&&n>=0&&n<=0xffffffff)||status!==0&&m[5]!=='0000000000000000')throw invalid();
  const bytes=Buffer.alloc(8);bytes.writeBigUInt64LE(BigInt(`0x${m[5]}`));const value=bytes.readDoubleLE();if(!Number.isFinite(value))throw invalid();
  let text='';for(let i=0;i<m[6].length;i+=4){const code=parseInt(m[6].slice(i,i+4),16);if(!code)throw invalid();text+=String.fromCharCode(code);}
  if(!text.length)throw invalid();return {status,caller,count,maximum,score:status===0?value:null,text};
}
export function readCompoundScoreReference(directory){
  const trace=JSON.parse(fs.readFileSync(path.join(directory,'capture-complete.json'),'utf8')).compoundScoreTrace;
  if(!trace||!Number.isInteger(trace.calls)||trace.calls<0||trace.calls>8192||trace.saved!==trace.calls||trace.failed!==0)throw invalid();
  const files=fs.readdirSync(directory).filter((name)=>/^compound-score-\d+\.txt$/u.test(name));if(files.length!==trace.calls)throw invalid();
  return Array.from({length:trace.calls},(_,i)=>{const file=path.join(directory,`compound-score-${i+1}.txt`),stat=fs.statSync(file);if(!stat.isFile()||stat.size<1||stat.size>8192)throw invalid();return parseCompoundScore(fs.readFileSync(file,'utf8'));});
}
