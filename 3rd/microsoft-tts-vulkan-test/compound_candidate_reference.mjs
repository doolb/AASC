/** 校验原复合词候选调用的有界输入、模式和缓存状态。 */
import fs from 'node:fs';import path from 'node:path';
const invalid=()=>new Error('原复合词候选参考无效或不完整');
/** 按方法区分词典查询 flags 与虚方法地址。 */
function parseLookupMetadata(method, parts, finiteDouble) {
  const [first, second, third] = parts.slice(0, 3).map(Number);
  if (![first, second, third].every(Number.isSafeInteger)) throw invalid();
  if (method === 4) {
    if (parts.length !== 4 || first > 4096 || second < 1 || third < 1 || second >= 0x5b0000 || third >= 0x5b0000 || !/^[0-9a-f]{16}$/u.test(parts[3])) throw invalid();
    return { rules: first, classifier: [second, third], ratio: finiteDouble(parts[3]) };
  }
  if (![2,3].includes(method) || first < (method === 2 ? 1 : 0) || first >= (method === 2 ? 0x5b0000 : 0x100000000) || second > 0xffffffff || third > 65535) throw invalid();
  const result = method === 2 ? { inner: first, filter: second, language: third } : { flags: first, filter: second, language: third };
  if (parts[3] !== undefined) {
    if (method !== 2 || !/^\d+$/u.test(parts[3])) throw invalid();
    const select = Number(parts[3]); if (!Number.isInteger(select) || select >= 0x5b0000) throw invalid(); result.select = select;
  }
  return result;
}
function parseLookup(raw, finiteDouble) {
  const match = /^(\d|1[01]):(-?\d+):(-|[0-9a-f]+)(?:@(\d+-\d+-\d+(?:-[0-9a-f]+)?))?$/u.exec(raw);
  if (!match) throw invalid();
  const method = Number(match[1]), status = Number(match[2]), hex = match[3];
  if (!Number.isInteger(status) || status < -2147483648 || status > 2147483647 || hex !== '-' && (hex.length % 4 || hex.length > 512)) throw invalid();
  let text = '';
  if (hex !== '-') for (let index = 0; index < hex.length; index += 4) {
    const code = parseInt(hex.slice(index, index + 4), 16); if (!code) throw invalid(); text += String.fromCharCode(code);
  }
  if (!text && method !== 5) throw invalid();
  const result = { method, status, text };
  if (match[4] !== undefined) Object.assign(result, parseLookupMetadata(method, match[4].split('-'), finiteDouble));
  return result;
}
export function parseCompoundCandidate(raw){
  if(typeof raw!=='string'||raw.length>16384)throw invalid();
  const m=/^status=(-?\d+) mode=(\d+) before=(\d+),(\d+),(\d+) after=(\d+),(\d+),(\d+) threshold=([0-9a-f]{16}) score=([0-9a-f]{16})(?: language=(\d+) maximum=(\d+) provider=(\d+),(\d+)(?: scopes=([-\d,]+) providers=([-\d,]+)(?: lookups=([-\da-f:,@]+))?)?)? text=([-0-9a-f]+)\r?\n$/u.exec(raw);if(!m)throw invalid();
  const status=Number(m[1]),mode=Number(m[2]),before=m.slice(3,6).map(Number),after=m.slice(6,9).map(Number),hex=m[18];
  if(!Number.isSafeInteger(status)||!Number.isInteger(mode)||mode<0||mode>2||[...before,...after].some((value)=>!Number.isInteger(value)||value<0||value>0xffffffff)||hex!=='-'&&(hex.length%4||hex.length>2000||!/^[0-9a-f]+$/u.test(hex)))throw invalid();
  let text='';if(hex!=='-')for(let i=0;i<hex.length;i+=4){const code=parseInt(hex.slice(i,i+4),16);if(!code)throw invalid();text+=String.fromCharCode(code);}
  const number=(bits)=>{const bytes=Buffer.alloc(8);bytes.writeBigUInt64LE(BigInt(`0x${bits}`));const value=bytes.readDoubleLE();if(!Number.isFinite(value))throw invalid();return value;};
  const result={status,mode,before,after,threshold:number(m[9]),score:number(m[10]),text};
  if(m[11]!==undefined){const [language,maximum,provider0,provider1]=m.slice(11,15).map(Number);if(language>65535||maximum>0xffffffff||provider0<1||provider1<1||provider0>=0x5b0000||provider1>=0x5b0000)throw invalid();Object.assign(result,{language,maximum,provider:[provider0,provider1]});}
  if(m[15]!==undefined){const chain=(value)=>{if(value==='-')return [];const parts=value.split(',');if(parts.length>32)throw invalid();return parts.map((pair)=>{if(!/^\d+-\d+$/u.test(pair))throw invalid();const values=pair.split('-').map(Number);if(values.some((n)=>n<1||n>=0x5b0000))throw invalid();return values;});};result.scopes=chain(m[15]);result.providers=chain(m[16]);}
  if(m[17]!==undefined){const parts=m[17]==='-'?[]:m[17].split(',');if(parts.length>64)throw invalid();result.lookups=parts.map((part)=>parseLookup(part,number));}
  return result;
}
export function readCompoundCandidateReference(directory){
  const trace=JSON.parse(fs.readFileSync(path.join(directory,'capture-complete.json'),'utf8')).compoundCandidateTrace;
  if(!trace||!Number.isInteger(trace.calls)||trace.calls<0||trace.calls>8192||trace.saved!==trace.calls||trace.failed!==0)throw invalid();
  const files=fs.readdirSync(directory).filter((name)=>/^compound-candidate-\d+\.txt$/u.test(name));if(files.length!==trace.calls)throw invalid();
  return Array.from({length:trace.calls},(_,i)=>{const file=path.join(directory,`compound-candidate-${i+1}.txt`),stat=fs.statSync(file);if(!stat.isFile()||stat.size<1||stat.size>16384)throw invalid();return parseCompoundCandidate(fs.readFileSync(file,'utf8'));});
}
