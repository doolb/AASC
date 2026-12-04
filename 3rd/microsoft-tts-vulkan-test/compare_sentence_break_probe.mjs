/** 比较短句外层投影；内部扫描字段仍来自同次原参考。 */
import path from 'node:path';
import {readReferenceCapture} from './reference_compare.mjs';
import {readSentenceBreakReference} from './sentence_break_reference.mjs';
import {buildSentenceBreakSamples} from './sentence_break_samples.mjs';
import {projectNativeSentenceBreak} from './native_sentence_break.mjs';
try{
  if(!process.argv[2])throw new Error('请提供隔离参考目录');const directory=path.resolve(process.argv[2]);readReferenceCapture(directory,{requireComplete:true});
  const samples=buildSentenceBreakSamples(),reference=readSentenceBreakReference(directory);
  for(let i=0;i<samples.length;i++){
    const {status,length,flag,scannerOffset,flag310,flag314}=reference[i];
    if(JSON.stringify(projectNativeSentenceBreak(samples[i],{scannerOffset,flag310,flag314}))!==JSON.stringify({status,length,flag}))throw new Error(`原句子外层结果不一致：样本 ${i}`);
  }
  console.log(JSON.stringify({cases:samples.length,matched:true,scope:'短文本外层投影；内部扫描偏移和结束标志来自原参考'}));
}catch(error){console.error(error.message);process.exitCode=1;}
