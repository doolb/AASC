/** 校验原谓词人工参考的样本顺序与完整性。 */
import fs from 'node:fs';
import path from 'node:path';
import {kindPredicateValues,kindPredicateOperators,kindPredicateNumbers,extendedKindPredicateOperators} from './kind_predicate_samples.mjs';
const invalid=()=>new Error('原类别谓词参考无效或不完整');
export function readKindPredicateReference(directory){
  const trace=JSON.parse(fs.readFileSync(path.join(directory,'capture-complete.json'),'utf8')).kindPredicateTrace;
  if(!trace||trace.calls!==1||trace.saved!==1||trace.failed!==0)throw invalid();
  const file=path.join(directory,'predicate-probe.txt'),stat=fs.statSync(file);if(!stat.isFile()||stat.size<1||stat.size>8*1024*1024)throw invalid();
  const raw=fs.readFileSync(file,'utf8');if(!raw.endsWith('\n'))throw invalid();const lines=raw.replace(/\r\n/gu,'\n').slice(0,-1).split('\n');
  const header=lines.shift(),extended=header===`strings=${kindPredicateValues.length} operators=${extendedKindPredicateOperators.length} numbers=5`;
  if(!extended&&header!==`strings=${kindPredicateValues.length} operators=${kindPredicateOperators.length}`)throw invalid();
  const operators=extended?extendedKindPredicateOperators:kindPredicateOperators,numericOperators=extended?[1,2,3,4,5]:[1];
  if(lines.length!==kindPredicateValues.length**2*operators.length+kindPredicateNumbers.length**2*numericOperators.length)throw invalid();
  const n=kindPredicateValues.length,squares=n*n;
  const result=lines.map((line,index)=>{
    const match=/^(\d+) (\d+) (\d+) ([01])$/u.exec(line);if(!match)throw invalid();
    const [op,i,j,result]=match.slice(1).map(Number),stringCase=index<operators.length*squares;
    const local=stringCase?index%squares:index-operators.length*squares,side=stringCase?n:kindPredicateNumbers.length;
    const expected=stringCase?operators[Math.floor(index/squares)]:numericOperators[Math.floor((index-operators.length*squares)/kindPredicateNumbers.length**2)];
    if(op!==expected||i!==Math.floor(local/side)%side||j!==local%side)throw invalid();return result===1;
  });
  return Object.assign(result,{operators,numericOperators});
}
