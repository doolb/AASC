/** 校验原分类器人工词链写回参考。 */
import fs from 'node:fs';
import path from 'node:path';
const invalid=()=>new Error('原分类写回参考无效或不完整');
export function readKindWritebackReference(directory){
  const trace=JSON.parse(fs.readFileSync(path.join(directory,'capture-complete.json'),'utf8')).kindRulesTrace;
  if(!trace||trace.calls!==1||trace.saved!==1||trace.failed!==0)throw invalid();
  const file=path.join(directory,'kind-writeback-probe.txt'),stat=fs.statSync(file);if(!stat.isFile()||stat.size<1||stat.size>4*1024*1024)throw invalid();
  const raw=fs.readFileSync(file,'utf8');if(!raw.endsWith('\n'))throw invalid();const lines=raw.replace(/\r\n/gu,'\n').slice(0,-1).split('\n');
  const head=/^mode=(\d+) size=(\d+) keys=(\d+) cases=(\d+)$/u.exec(lines.shift());if(!head)throw invalid();const mode=Number(head[1]),size=Number(head[2]),keys=Number(head[3]),cases=Number(head[4]);
  if(![0,1].includes(mode)||size<20||size>4*1024*1024||keys<1||keys>1024||cases!==(keys+1)*48||lines.length!==cases)throw invalid();
  const results=lines.map((line,index)=>{const m=/^(\d+) (-?\d+) (\d+) (\d+) (\d+)$/u.exec(line);if(!m||Number(m[1])!==index)throw invalid();
    const [status,kind,subtype,previousSubtype]=m.slice(2).map(Number);if(![0,1].includes(status)||![0,1,4].includes(kind)||subtype>0xffffffff||previousSubtype>0xffffffff)throw invalid();return {status,kind,subtype,previousSubtype};});
  return {mode,size,keys,results};
}
export function nativeKindWritebackSample(index,table){
  if(!table||!Number.isInteger(table.count)||!Number.isInteger(index)||index<0||index>=(table.count+1)*48)throw invalid();
  let value=index;const sub=value%2;value=Math.floor(value/2);const kind=[0,1,4][value%3];value=Math.floor(value/3);const mode=value%4;value=Math.floor(value/4);const variant=value%2,key=Math.floor(value/2);
  const word={text:key===table.count?'__AASC_UNKNOWN_KEY__':table.keyAt(key),kind,subtype:sub?8:0},words=mode?[{kind:[0,0,1,4][mode],subtype:7},word]:[word];
  return {words,current:words.length-1,variant};
}
