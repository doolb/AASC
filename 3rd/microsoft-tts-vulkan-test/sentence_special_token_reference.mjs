/** 校验隔离参考中的词元数值；不读取或导出语言词表内容。 */
import fs from 'node:fs';import path from 'node:path';
const invalid=()=>new Error('原特殊词元参考无效或不完整');
export function readSentenceSpecialTokenReference(directory,entries){
  if(!Number.isInteger(entries)||entries<1||entries>1024)throw invalid();
  const trace=JSON.parse(fs.readFileSync(path.join(directory,'capture-complete.json'),'utf8')).sentenceBreakTrace;
  if(!trace||trace.calls!==1||trace.saved!==1||trace.failed!==0)throw invalid();
  const file=path.join(directory,'sentence-special-token-reference.txt'),stat=fs.statSync(file);if(!stat.isFile()||stat.size<1||stat.size>1024*1024)throw invalid();
  const raw=fs.readFileSync(file,'utf8');if(!raw.endsWith('\n'))throw invalid();const lines=raw.replace(/\r\n/gu,'\n').slice(0,-1).split('\n');
  if(lines.shift()!==`cases=${entries*5}`||lines.length!==entries*5)throw invalid();
  return lines.map((line,index)=>{
    const fields=line.split(' ');if(fields.some((x)=>!/^\d+$/u.test(x))&&!(fields.length===3&&fields[2]==='-1'&&fields.slice(0,2).every((x)=>/^\d+$/u.test(x))))throw invalid();
    const values=fields.map(Number);if(values[0]!==Math.floor(index/5)||values[1]!==index%5)throw invalid();
    if(values.length===3&&values[2]===-1)return null;
    if(values.length!==9||values.slice(2).some((n)=>!Number.isSafeInteger(n)||n<0||n>512))throw invalid();
    const [, ,status,type,start,length,attribute,flags,end]=values;
    if(status>1||start!==0||end>512||length>512)throw invalid();return {status,type,start,length,attribute,flags,end};
  });
}
