/** 校验原复合词候选调用的有界输入、模式和缓存状态。 */
import fs from 'node:fs';import path from 'node:path';
const invalid=()=>new Error('原复合词候选参考无效或不完整');
export function parseCompoundCandidate(raw){
  if(typeof raw!=='string'||raw.length>8192)throw invalid();
  const m=/^status=(-?\d+) mode=(\d+) before=(\d+),(\d+),(\d+) after=(\d+),(\d+),(\d+) threshold=([0-9a-f]{16}) score=([0-9a-f]{16})(?: language=(\d+) maximum=(\d+) provider=(\d+),(\d+)(?: scopes=([-\d,]+) providers=([-\d,]+)(?: lookups=([-\da-f:,]+))?)?)? text=([-0-9a-f]+)\r?\n$/u.exec(raw);if(!m)throw invalid();
  const status=Number(m[1]),mode=Number(m[2]),before=m.slice(3,6).map(Number),after=m.slice(6,9).map(Number),hex=m[18];
  if(!Number.isSafeInteger(status)||!Number.isInteger(mode)||mode<0||mode>2||[...before,...after].some((value)=>!Number.isInteger(value)||value<0||value>0xffffffff)||hex!=='-'&&(hex.length%4||hex.length>2000||!/^[0-9a-f]+$/u.test(hex)))throw invalid();
  let text='';if(hex!=='-')for(let i=0;i<hex.length;i+=4){const code=parseInt(hex.slice(i,i+4),16);if(!code)throw invalid();text+=String.fromCharCode(code);}
  const number=(bits)=>{const bytes=Buffer.alloc(8);bytes.writeBigUInt64LE(BigInt(`0x${bits}`));const value=bytes.readDoubleLE();if(!Number.isFinite(value))throw invalid();return value;};
  const result={status,mode,before,after,threshold:number(m[9]),score:number(m[10]),text};
  if(m[11]!==undefined){const [language,maximum,provider0,provider1]=m.slice(11,15).map(Number);if(language>65535||maximum>0xffffffff||provider0<1||provider1<1||provider0>=0x5b0000||provider1>=0x5b0000)throw invalid();Object.assign(result,{language,maximum,provider:[provider0,provider1]});}
  if(m[15]!==undefined){const chain=(value)=>{if(value==='-')return [];const parts=value.split(',');if(parts.length>32)throw invalid();return parts.map((pair)=>{if(!/^\d+-\d+$/u.test(pair))throw invalid();const values=pair.split('-').map(Number);if(values.some((n)=>n<1||n>=0x5b0000))throw invalid();return values;});};result.scopes=chain(m[15]);result.providers=chain(m[16]);}
  if(m[17]!==undefined){const parts=m[17]==='-'?[]:m[17].split(',');if(parts.length>32)throw invalid();result.lookups=parts.map((part)=>{const match=/^([012]):(-?\d+):([0-9a-f]+)$/u.exec(part);if(!match||match[3].length%4||match[3].length>512)throw invalid();const code=Number(match[2]);if(!Number.isInteger(code)||code< -2147483648||code>2147483647)throw invalid();let word='';for(let i=0;i<match[3].length;i+=4){const n=parseInt(match[3].slice(i,i+4),16);if(!n)throw invalid();word+=String.fromCharCode(n);}return {method:Number(match[1]),status:code,text:word};});}
  return result;
}
export function readCompoundCandidateReference(directory){
  const trace=JSON.parse(fs.readFileSync(path.join(directory,'capture-complete.json'),'utf8')).compoundCandidateTrace;
  if(!trace||!Number.isInteger(trace.calls)||trace.calls<0||trace.calls>8192||trace.saved!==trace.calls||trace.failed!==0)throw invalid();
  const files=fs.readdirSync(directory).filter((name)=>/^compound-candidate-\d+\.txt$/u.test(name));if(files.length!==trace.calls)throw invalid();
  return Array.from({length:trace.calls},(_,i)=>{const file=path.join(directory,`compound-candidate-${i+1}.txt`),stat=fs.statSync(file);if(!stat.isFile()||stat.size<1||stat.size>8192)throw invalid();return parseCompoundCandidate(fs.readFileSync(file,'utf8'));});
}
