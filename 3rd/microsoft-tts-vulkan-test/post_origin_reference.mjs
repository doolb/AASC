/** 核验原初始词列表及独立追踪结束清单。 */
import fs from 'node:fs';
import path from 'node:path';
const invalid=()=>new Error('原初始词链追踪无效或不完整');
const decode=(hex,maximum)=>{
  if(hex.length%4 || hex.length>maximum*4 || /[^0-9a-f]/u.test(hex))throw invalid();
  let text='';for(let at=0;at<hex.length;at+=4)text+=String.fromCharCode(parseInt(hex.slice(at,at+4),16));
  if(text.includes('\0'))throw invalid();return text;
};
export function readPostOriginReference(directory) {
  const completion=JSON.parse(fs.readFileSync(path.join(directory,'capture-complete.json'),'utf8')),trace=completion.postOriginTrace;
  if(!trace || !Number.isInteger(trace.calls) || trace.calls<1 || trace.calls>64 || trace.saved!==trace.calls || trace.failed!==0)throw invalid();
  return Array.from({length:trace.calls},(_,index)=>{
    const file=path.join(directory,`post-origin-${index+1}.txt`),stat=fs.statSync(file);
    if(!stat.isFile() || stat.size<1 || stat.size>4*1024*1024)throw invalid();
    const text=fs.readFileSync(file,'utf8');if(!text.endsWith('\n'))throw invalid();
    const lines=text.replace(/\r\n/gu,'\n').slice(0,-1).split('\n'),header=/^source=([0-9a-f]+) count=(\d+)$/u.exec(lines.shift());
    if(!header || Number(header[2])<1 || Number(header[2])>1024 || Number(header[2])!==lines.length)throw invalid();
    const source=decode(header[1],4096);
    const words=lines.map((line)=>{
      const match=/^type=(\d+) text=([0-9a-f]+) category=([0-9a-f]*) tag=(\d+)$/u.exec(line);
      if(!match)throw invalid();
      const type=Number(match[1]),tag=Number(match[4]),value=decode(match[2],512),category=decode(match[3],256);
      if(![0,1].includes(type) || !Number.isInteger(tag) || tag>65535 || (type===0 ? category!=='' : !category))throw invalid();
      return {type,text:value,category,tag};
    });
    return {source,words};
  });
}
