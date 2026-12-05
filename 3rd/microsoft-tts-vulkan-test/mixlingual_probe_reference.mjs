/** 只读取隔离原查询的受控结果；结束计数与真实调用必须同时完整。 */
import fs from 'node:fs';import path from 'node:path';
import {readCasePronunciationReference} from './case_pronunciation_reference.mjs';
const invalid=()=>new Error('原混语词典探针无效或不完整');
export function mixlingualProbeWord(index){
  if(!Number.isInteger(index)||index<0||index>=2756)throw invalid();
  const letter=(value)=>String.fromCharCode((value<26?65:97)+value%26);
  if(index<52)return letter(index);const pair=index-52;return letter(Math.floor(pair/52))+letter(pair%52);
}
export function parseMixlingualProbe(raw,{expectedCount=2756}={}){
  if(typeof raw!=='string'||!Number.isInteger(expectedCount)||expectedCount<1||expectedCount>2756||raw.length>2*1024*1024||!raw.endsWith('\n'))throw invalid();
  const lines=raw.replace(/\r\n/gu,'\n').slice(0,-1).split('\n');
  if(lines.length!==expectedCount+2||lines[0]!==`cases=${expectedCount}`||lines.at(-1)!==`end=${expectedCount}`)throw invalid();
  return lines.slice(1,-1).map((line,index)=>{
    const m=/^case (\d+) ([01]) (\d+) ([-0-9a-f]+)$/u.exec(line);if(!m||Number(m[1])!==index)throw invalid();
    const status=Number(m[2]),length=Number(m[3]),hex=m[4];
    if(!Number.isInteger(length)||length>384||(status===1?length!==0||hex!=='-':length===0||hex.length!==length*4||!/^[0-9a-f]+$/u.test(hex)))throw invalid();
    const ids=Array.from({length},(_,i)=>parseInt(hex.slice(i*4,i*4+4),16));if(ids.some((id)=>id===0))throw invalid();
    return {status,ids};
  });
}
export function readMixlingualProbe(directory){
  const events=readCasePronunciationReference(directory);
  if(!events.some((event)=>event.call===11&&event.flags===80&&event.auxiliary===2052))throw invalid();
  const file=path.join(directory,'mixlingual-probe.txt'),stat=fs.statSync(file);if(!stat.isFile()||stat.size<1||stat.size>2*1024*1024)throw invalid();
  return parseMixlingualProbe(fs.readFileSync(file,'utf8'));
}
