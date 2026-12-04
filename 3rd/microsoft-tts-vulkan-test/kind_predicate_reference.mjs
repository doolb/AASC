/** 校验原谓词人工参考的样本顺序与完整性。 */
import fs from 'node:fs';
import path from 'node:path';
import {kindPredicateValues,kindPredicateOperators,kindPredicateNumbers,kindPredicateCount} from './kind_predicate_samples.mjs';
const invalid=()=>new Error('原类别谓词参考无效或不完整');
export function readKindPredicateReference(directory){
  const trace=JSON.parse(fs.readFileSync(path.join(directory,'capture-complete.json'),'utf8')).kindPredicateTrace;
  if(!trace||trace.calls!==1||trace.saved!==1||trace.failed!==0)throw invalid();
  const file=path.join(directory,'predicate-probe.txt'),stat=fs.statSync(file);if(!stat.isFile()||stat.size<1||stat.size>8*1024*1024)throw invalid();
  const raw=fs.readFileSync(file,'utf8');if(!raw.endsWith('\n'))throw invalid();const lines=raw.replace(/\r\n/gu,'\n').slice(0,-1).split('\n');
  if(lines.shift()!==`strings=${kindPredicateValues.length} operators=${kindPredicateOperators.length}`||lines.length!==kindPredicateCount)throw invalid();
  const n=kindPredicateValues.length,squares=n*n;
  return lines.map((line,index)=>{
    const match=/^(\d+) (\d+) (\d+) ([01])$/u.exec(line);if(!match)throw invalid();
    const [op,i,j,result]=match.slice(1).map(Number),stringCase=index<kindPredicateOperators.length*squares;
    const local=stringCase?index%squares:index-kindPredicateOperators.length*squares,side=stringCase?n:kindPredicateNumbers.length;
    const expected=stringCase?kindPredicateOperators[Math.floor(index/squares)]:1;
    if(op!==expected||i!==Math.floor(local/side)||j!==local%side)throw invalid();return result===1;
  });
}
