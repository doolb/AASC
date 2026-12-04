/** 核验原韵律入口词文本和独立追踪结束计数。 */
import fs from 'node:fs';
import path from 'node:path';
const invalid=()=>new Error('原韵律入口追踪无效或不完整');
const decode=(hex)=>{
  if(!hex.length || hex.length%4 || hex.length>2048 || /[^0-9a-f]/u.test(hex))throw invalid();
  let value='';for(let at=0;at<hex.length;at+=4)value+=String.fromCharCode(parseInt(hex.slice(at,at+4),16));
  if(value.includes('\0'))throw invalid();return value;
};
export function readPostProsodyReference(directory){
  const completion=JSON.parse(fs.readFileSync(path.join(directory,'capture-complete.json'),'utf8')),trace=completion.postProsodyTrace;
  if(!trace || !Number.isInteger(trace.calls) || trace.calls<1 || trace.calls>64 || trace.saved!==trace.calls || trace.failed!==0)throw invalid();
  return Array.from({length:trace.calls},(_,index)=>{
    const file=path.join(directory,`post-prosody-${index+1}.txt`),stat=fs.statSync(file);
    if(!stat.isFile() || stat.size<1 || stat.size>4*1024*1024)throw invalid();
    const text=fs.readFileSync(file,'utf8');if(!text.endsWith('\n'))throw invalid();
    const lines=text.replace(/\r\n/gu,'\n').slice(0,-1).split('\n'),header=/^count=(\d+)$/u.exec(lines.shift());
    if(!header || Number(header[1])<1 || Number(header[1])>1024 || Number(header[1])!==lines.length)throw invalid();
    const words=lines.map((line)=>{const match=/^kind=(\d+) text=([0-9a-f]+)$/u.exec(line);if(!match)throw invalid();return{kind:Number(match[1]),text:decode(match[2])};});
    if(words[0].kind!==3 || words[0].text!==' ' || words.slice(1).some((word)=>![0,1].includes(word.kind)))throw invalid();
    return words.slice(1).map((word)=>word.text);
  });
}
