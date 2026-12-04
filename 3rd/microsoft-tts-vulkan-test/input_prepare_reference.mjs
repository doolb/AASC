/** 核验隔离原前置处理探针的完整码元表和人工序列。 */
import fs from 'node:fs';
import path from 'node:path';
const invalid=()=>new Error('原输入前置处理参考无效或不完整');
const decode=(hex)=>{
  if(!hex.length || hex.length%4 || hex.length>2004 || /[^0-9a-f]/u.test(hex))throw invalid();
  let text='';for(let at=0;at<hex.length;at+=4)text+=String.fromCharCode(parseInt(hex.slice(at,at+4),16));
  if(text.includes('\0'))throw invalid();return text;
};
const lines=(file)=>{
  const stat=fs.statSync(file);if(!stat.isFile() || stat.size<1 || stat.size>16*1024*1024)throw invalid();
  const text=fs.readFileSync(file,'utf8');if(!text.endsWith('\n'))throw invalid();
  return text.replace(/\r\n/gu,'\n').slice(0,-1).split('\n');
};
export function readInputPrepareReference(directory){
  const completion=JSON.parse(fs.readFileSync(path.join(directory,'capture-complete.json'),'utf8')),trace=completion.inputPrepareTrace;
  if(!trace || trace.calls!==1 || trace.saved!==1 || trace.failed!==0)throw invalid();
  const file=path.join(directory,'input-prepare-map.bin'),stat=fs.statSync(file);
  if(!stat.isFile() || stat.size!==4+65535*4)throw invalid();
  const map=fs.readFileSync(file);if(map.readUInt32LE(0)!==65535)throw invalid();
  const inputs=lines(path.join(directory,'input-prepare-input.txt')),outputs=lines(path.join(directory,'input-prepare-reference.txt'));
  if(inputs.length!==outputs.length || inputs.length>20000)throw invalid();
  const samples=inputs.map((input,index)=>{
    const match=/^case=(\d+) status=(-?\d+) text=([0-9a-f]+)$/u.exec(outputs[index]);
    if(!match || Number(match[1])!==index)throw invalid();
    const source=decode(input),result=decode(match[3]),status=Number(match[2]);
    if(source.length!==result.length || ![1,-2147418113].includes(status))throw invalid();
    return {source,result,status};
  });
  return {map,samples};
}
