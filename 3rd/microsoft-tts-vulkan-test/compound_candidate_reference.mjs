/** 校验原复合词候选调用的有界输入、模式和缓存状态。 */
import fs from 'node:fs';import path from 'node:path';
const invalid=()=>new Error('原复合词候选参考无效或不完整');
export function parseCompoundCandidate(raw){
  if(typeof raw!=='string'||raw.length>8192)throw invalid();
  const m=/^status=(-?\d+) mode=(\d+) before=(\d+),(\d+),(\d+) after=(\d+),(\d+),(\d+) threshold=([0-9a-f]{16}) score=([0-9a-f]{16}) text=([-0-9a-f]+)\r?\n$/u.exec(raw);if(!m)throw invalid();
  const status=Number(m[1]),mode=Number(m[2]),before=m.slice(3,6).map(Number),after=m.slice(6,9).map(Number),hex=m[11];
  if(!Number.isSafeInteger(status)||!Number.isInteger(mode)||mode<0||mode>2||[...before,...after].some((value)=>!Number.isInteger(value)||value<0||value>0xffffffff)||hex!=='-'&&(hex.length%4||hex.length>2000||!/^[0-9a-f]+$/u.test(hex)))throw invalid();
  let text='';if(hex!=='-')for(let i=0;i<hex.length;i+=4){const code=parseInt(hex.slice(i,i+4),16);if(!code)throw invalid();text+=String.fromCharCode(code);}
  const number=(bits)=>{const bytes=Buffer.alloc(8);bytes.writeBigUInt64LE(BigInt(`0x${bits}`));const value=bytes.readDoubleLE();if(!Number.isFinite(value))throw invalid();return value;};
  return {status,mode,before,after,threshold:number(m[9]),score:number(m[10]),text};
}
export function readCompoundCandidateReference(directory){
  const trace=JSON.parse(fs.readFileSync(path.join(directory,'capture-complete.json'),'utf8')).compoundCandidateTrace;
  if(!trace||!Number.isInteger(trace.calls)||trace.calls<0||trace.calls>8192||trace.saved!==trace.calls||trace.failed!==0)throw invalid();
  const files=fs.readdirSync(directory).filter((name)=>/^compound-candidate-\d+\.txt$/u.test(name));if(files.length!==trace.calls)throw invalid();
  return Array.from({length:trace.calls},(_,i)=>{const file=path.join(directory,`compound-candidate-${i+1}.txt`),stat=fs.statSync(file);if(!stat.isFile()||stat.size<1||stat.size>8192)throw invalid();return parseCompoundCandidate(fs.readFileSync(file,'utf8'));});
}
