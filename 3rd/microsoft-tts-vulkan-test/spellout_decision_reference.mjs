/** 严格读取原拼读判定探针，参考数据仅保存在本机。 */
import fs from 'node:fs';import path from 'node:path';
import {readCasePronunciationReference} from './case_pronunciation_reference.mjs';
const invalid=()=>new Error('原拼读判定探针无效或不完整');
export function parseSpelloutDecisionProbe(raw,{expectedCount=8582}={}){
  if(typeof raw!=='string'||!Number.isInteger(expectedCount)||expectedCount<1||expectedCount>8582||raw.length>1024*1024||!raw.endsWith('\n'))throw invalid();
  const lines=raw.replace(/\r\n/gu,'\n').slice(0,-1).split('\n');
  if(lines.length!==expectedCount+2||lines[0]!==`cases=${expectedCount}`||lines.at(-1)!==`end=${expectedCount}`)throw invalid();
  return lines.slice(1,-1).map((line,index)=>{const m=/^case (\d+) ([01])$/u.exec(line);if(!m||Number(m[1])!==index)throw invalid();return Number(m[2]);});
}
export function readSpelloutDecisionProbe(directory){
  const events=readCasePronunciationReference(directory);if(!events.some((event)=>event.call===5&&event.text==='A/SPELL'))throw invalid();
  const file=path.join(directory,'spellout-decision-probe.txt'),stat=fs.statSync(file);if(!stat.isFile()||stat.size<1||stat.size>1024*1024)throw invalid();
  return parseSpelloutDecisionProbe(fs.readFileSync(file,'utf8'));
}
export function* spelloutDecisionCases(){
  for(let length=5;length<=12;length++)for(let mask=0;mask<2**length;mask++)yield Array.from({length},(_,i)=>mask&(2**i)?'A':'B').join('');
  for(let letter=0;letter<26;letter++)for(let position=0;position<8;position++)for(let background=0;background<2;background++){
    const chars=Array(8).fill(background?'A':'B');chars[position]=String.fromCharCode(65+letter);yield chars.join('');
  }
  for(const [index,length] of [13,13,32,32,127,127].entries())yield Array.from({length},(_,i)=>index%2?(i%2?'A':'B'):'B').join('');
}
