/** 原引号范围阶段的词对象、范围及完整性校验。 */
import fs from 'node:fs';
import path from 'node:path';
const invalid=()=>new Error('原引号阶段参考无效或不完整');
export function readQuoteChainReference(directory){
  const trace=JSON.parse(fs.readFileSync(path.join(directory,'capture-complete.json'),'utf8')).quoteChainTrace;
  if(!trace||!Number.isInteger(trace.calls)||trace.calls<1||trace.calls>64||trace.saved!==trace.calls||trace.failed!==0)throw invalid();
  return Array.from({length:trace.calls},(_,index)=>{
    const file=path.join(directory,`quote-chain-${index+1}.txt`),stat=fs.statSync(file);
    if(!stat.isFile()||stat.size<1||stat.size>1024*1024)throw invalid();
    const text=fs.readFileSync(file,'utf8');if(!text.endsWith('\n'))throw invalid();
    const lines=text.replace(/\r\n/gu,'\n').slice(0,-1).split('\n'),head=/^config=(\d+) status=(-?\d+) count=(\d+) groups=(\d+)$/u.exec(lines.shift());
    if(!head)throw invalid();const config=Number(head[1]),status=Number(head[2]),count=Number(head[3]),groupCount=Number(head[4]);
    if(config>0xffffffff||count<1||count>1024||groupCount>1024||lines.length!==count*2+groupCount)throw invalid();
    const words=lines.slice(0,count*2).map((line)=>{
      const fields=line.split(' ');if(fields.length!==9)throw invalid();
      const hex=fields.pop();if(hex!=='-'&&(!/^[0-9a-f]+$/u.test(hex)||hex.length%4||hex.length>16384))throw invalid();
      if(fields.some((field)=>!/^[-]?\d+$/u.test(field)||!Number.isSafeInteger(Number(field))))throw invalid();
      const [kind,pronNonempty,syllables,state,level,marker,stateLocked,guardB]=fields.map(Number);
      if(![0,1].includes(pronNonempty)||syllables<0||syllables>4096)throw invalid();
      const pronCodes=hex==='-'?[]:Array.from({length:hex.length/4},(_,i)=>parseInt(hex.slice(i*4,i*4+4),16));
      if(pronCodes.some((code)=>code===0)||Boolean(pronCodes.length)!==Boolean(pronNonempty))throw invalid();
      return {kind,pronNonempty,syllables,state,level,marker,stateLocked,guardB,pronCodes};
    });
    const groups=lines.slice(count*2).map((line)=>{const m=/^(\d+) (\d+)$/u.exec(line);if(!m||Number(m[1])>=Number(m[2])||Number(m[2])>=count)throw invalid();return {start:Number(m[1]),end:Number(m[2])};});
    return {config,status,before:words.slice(0,count),after:words.slice(count),groups};
  });
}
