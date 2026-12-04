/** 核验真实原范围构造输入、符号表及结束计数。 */
import fs from 'node:fs';
import path from 'node:path';
const invalid=()=>new Error('原范围构造追踪无效或不完整');
export function readQuoteRangesTrace(directory){
  const trace=JSON.parse(fs.readFileSync(path.join(directory,'capture-complete.json'),'utf8')).quoteRangesInputTrace;
  if(!trace||!Number.isInteger(trace.calls)||trace.calls<1||trace.calls>64||trace.saved!==trace.calls||trace.failed!==0)throw invalid();
  return Array.from({length:trace.calls},(_,index)=>{
    const file=path.join(directory,`quote-ranges-trace-${index+1}.txt`),stat=fs.statSync(file);
    if(!stat.isFile()||stat.size<1||stat.size>4*1024*1024)throw invalid();
    const text=fs.readFileSync(file,'utf8');if(!text.endsWith('\n'))throw invalid();
    const lines=text.replace(/\r\n/gu,'\n').slice(0,-1).split('\n'),head=/^enabled=(\d+) status=(-?\d+) words=(\d+) patterns=(\d+) groups=(\d+)$/u.exec(lines.shift());
    if(!head)throw invalid();const enabled=Number(head[1]),status=Number(head[2]),count=Number(head[3]),patternCount=Number(head[4]),groupCount=Number(head[5]);
    if(!enabled||count>1024||patternCount>128||groupCount>1024||lines.length!==count+patternCount+groupCount)throw invalid();
    const patterns=lines.splice(0,patternCount).map((line)=>{const m=/^(\d+) (\d+) (\d+)$/u.exec(line);if(!m)throw invalid();const [left,right,flag]=m.slice(1).map(Number);if(left<1||left>0xffff||right<1||right>0xffff||flag>0xffffffff)throw invalid();return {left,right,flag};});
    const words=lines.splice(0,count).map((line)=>{
      const m=/^(\d+) (-|[0-9a-f]+)$/u.exec(line);if(!m||Number(m[1])>0xffffffff)throw invalid();const hex=m[2];
      if(hex!=='-'&&(hex.length%4||hex.length>2048))throw invalid();
      let value='';if(hex!=='-')for(let i=0;i<hex.length;i+=4)value+=String.fromCharCode(parseInt(hex.slice(i,i+4),16));
      if(value.includes('\0'))throw invalid();return {kind:Number(m[1]),text:value};
    });
    const groups=lines.map((line)=>{const m=/^(\d+) (\d+)$/u.exec(line);if(!m||Number(m[1])>=Number(m[2])||Number(m[2])>=count)throw invalid();return {start:Number(m[1]),end:Number(m[2])};});
    return {status,patterns,words,groups};
  });
}
