/** 校验人工词文本参考完整性；参考仅保存在本地隔离目录。 */
import fs from 'node:fs';
import path from 'node:path';
const invalid=()=>new Error('原普通词文本参考无效或不完整');
const marks=[0x300,0x301,0x302,0x303,0x308,0x30a,0x327,0x304,0x315];
export const wordTextReferenceCount=65535+52*marks.length;
export function wordTextReferenceInput(index) {
  if(!Number.isInteger(index)||index<0||index>=wordTextReferenceCount)throw invalid();
  if(index<65535)return String.fromCharCode(index+1);
  const value=index-65535,letter=Math.floor(value/marks.length);
  return String.fromCharCode(letter<26?65+letter:97+letter-26,marks[value%marks.length]);
}
export function readWordTextReference(directory) {
  const trace=JSON.parse(fs.readFileSync(path.join(directory,'capture-complete.json'),'utf8')).wordTextTrace;
  if(!trace||trace.calls!==1||trace.saved!==1||trace.failed!==0)throw invalid();
  const file=path.join(directory,'word-text-probe.txt'),stat=fs.statSync(file);
  if(!stat.isFile()||stat.size<wordTextReferenceCount*3||stat.size>4*1024*1024)throw invalid();
  const data=fs.readFileSync(file,'utf8');if(!data.endsWith('\n'))throw invalid();
  const lines=data.replace(/\r\n/gu,'\n').slice(0,-1).split('\n');
  if(lines.length!==wordTextReferenceCount)throw invalid();
  return lines.map((line,index)=>{
    const match=/^(\d+) 0((?: [0-9a-f]{4}){0,3})$/u.exec(line);
    if(!match||Number(match[1])!==index)throw invalid();
    const codes=match[2]?match[2].slice(1).split(' ').map((value)=>parseInt(value,16)):[];
    if(codes.some((value)=>value===0))throw invalid();
    return String.fromCharCode(...codes);
  });
}
