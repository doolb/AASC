/** 检查人工原范围探针全部输出及结束计数。 */
import fs from 'node:fs';
import path from 'node:path';
import { QUOTE_RANGES_CASES } from './quote_ranges_samples.mjs';
const invalid=()=>new Error('原范围人工参考无效或不完整');
export function readQuoteRangesReference(directory){
  const trace=JSON.parse(fs.readFileSync(path.join(directory,'capture-complete.json'),'utf8')).quoteRangesTrace;
  if(!trace||trace.calls!==1||trace.saved!==1||trace.failed!==0)throw invalid();
  const file=path.join(directory,'quote-ranges-reference.txt'),stat=fs.statSync(file);
  if(!stat.isFile()||stat.size<1||stat.size>4*1024*1024)throw invalid();
  const text=fs.readFileSync(file,'utf8');if(!text.endsWith('\n'))throw invalid();
  const lines=text.replace(/\r\n/gu,'\n').slice(0,-1).split('\n');if(lines.length!==QUOTE_RANGES_CASES)throw invalid();
  return lines.map((line,index)=>{
    const fields=line.split(' ');if(fields.length<2||fields.some((field)=>!/^\d+$/u.test(field)))throw invalid();
    const [id,count,...pairs]=fields.map(Number);if(id!==index||count>8||pairs.length!==count*2)throw invalid();
    return Array.from({length:count},(_,i)=>{const start=pairs[i*2],end=pairs[i*2+1];if(start>=end||end>=5)throw invalid();return {start,end};});
  });
}
