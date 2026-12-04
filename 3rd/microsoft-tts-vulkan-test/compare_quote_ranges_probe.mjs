/** 逐项比较人工词链与原范围构造。 */
import path from 'node:path';
import { readReferenceCapture } from './reference_compare.mjs';
import { readQuoteRangesReference } from './quote_ranges_reference.mjs';
import { quoteRangesSample } from './quote_ranges_samples.mjs';
import { buildNativeQuoteRanges } from './native_quote_ranges.mjs';
try{
  if(!process.argv[2])throw new Error('请提供隔离参考目录');
  const directory=path.resolve(process.argv[2]);readReferenceCapture(directory,{requireComplete:true});
  const expected=readQuoteRangesReference(directory);let groups=0;
  for(let i=0;i<expected.length;i++){
    const {words,patterns}=quoteRangesSample(i),actual=buildNativeQuoteRanges(words,patterns);groups+=actual.length;
    if(JSON.stringify(actual)!==JSON.stringify(expected[i]))throw new Error(`原范围构造不一致：${i}`);
  }
  console.log(JSON.stringify({cases:expected.length,groups,matched:true,scope:'人工符号表与词链；不代表原资源加载或完整前端'}));
}catch(error){console.error(error.message);process.exitCode=1;}
