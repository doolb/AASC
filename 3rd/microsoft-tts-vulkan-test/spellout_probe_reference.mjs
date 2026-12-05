/** 原拼读探针完整性检查；捕获只留在本机。 */
import fs from 'node:fs';import path from 'node:path';
import {readCasePronunciationReference} from './case_pronunciation_reference.mjs';
const invalid=()=>new Error('原拼读探针无效或不完整');
export function parseSpelloutProbe(raw,{expectedCount=65558}={}){
  if(typeof raw!=='string'||!Number.isInteger(expectedCount)||expectedCount<1||expectedCount>65558||raw.length>8*1024*1024||!raw.endsWith('\n'))throw invalid();
  const lines=raw.replace(/\r\n/gu,'\n').slice(0,-1).split('\n');
  if(lines.length!==expectedCount+2||lines[0]!==`cases=${expectedCount}`||lines.at(-1)!==`end=${expectedCount}`)throw invalid();
  return lines.slice(1,-1).map((line,index)=>{
    const m=/^case (\d+) (\d+) (\d+) ([-0-9a-f]+)$/u.exec(line);if(!m||Number(m[1])!==index)throw invalid();
    const status=Number(m[2]),length=Number(m[3]),hex=m[4];
    if(!Number.isSafeInteger(status)||status<0||status>0xffffffff||!Number.isInteger(length)||length<0||length>384||
      (length===0?hex!=='-':!/^[0-9a-f]+$/u.test(hex)||hex.length!==length*4))throw invalid();
    const ids=Array.from({length},(_,i)=>parseInt(hex.slice(i*4,i*4+4),16));if(ids.some((code)=>code===0))throw invalid();
    return {status,ids};
  });
}
export function readSpelloutProbe(directory){
  const events=readCasePronunciationReference(directory);
  if(!events.some((event)=>event.call===5&&event.text==='A/SPELL'))throw invalid();
  const file=path.join(directory,'spellout-probe.txt'),stat=fs.statSync(file);if(!stat.isFile()||stat.size<1||stat.size>8*1024*1024)throw invalid();
  return parseSpelloutProbe(fs.readFileSync(file,'utf8'));
}
