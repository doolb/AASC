/** 读取原DLL文本映射前的单段XML文本及完整性清单。 */
import fs from 'node:fs';
import path from 'node:path';
const invalid=()=>new Error('原始输入文本追踪无效或不完整');
export function readInputRawReference(directory){
  const completion=JSON.parse(fs.readFileSync(path.join(directory,'capture-complete.json'),'utf8')),trace=completion.inputRawTrace;
  if(!trace || !Number.isInteger(trace.calls) || trace.calls<1 || trace.calls>64 || trace.saved!==trace.calls || trace.failed!==0)throw invalid();
  return Array.from({length:trace.calls},(_,index)=>{
    const file=path.join(directory,`input-raw-${index+1}.txt`),stat=fs.statSync(file);
    if(!stat.isFile() || stat.size<1 || stat.size>4096)throw invalid();
    const content=fs.readFileSync(file,'utf8'),match=/^length=(\d+) text=([0-9a-f]+)\r?\n$/u.exec(content);
    if(!match || Number(match[1])<1 || Number(match[1])>500 || match[2].length!==Number(match[1])*4)throw invalid();
    let text='';for(let at=0;at<match[2].length;at+=4)text+=String.fromCharCode(parseInt(match[2].slice(at,at+4),16));
    if(text.includes('\0'))throw invalid();return text;
  });
}
