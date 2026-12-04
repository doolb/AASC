/** 逐词对照原引号范围阶段。 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readReferenceCapture } from './reference_compare.mjs';
import { readQuoteChainReference } from './quote_chain_reference.mjs';
import { applyNativeQuoteChain } from './native_quote_chain.mjs';
import { buildNativeQuoteWords,loadNativeSyllableDelimiters } from './native_syllable_count.mjs';
try{
  if(!process.argv[2])throw new Error('请提供隔离参考目录');
  const directory=path.resolve(process.argv[2]);readReferenceCapture(directory,{requireComplete:true});
  const captures=readQuoteChainReference(directory),delimiter=loadNativeSyllableDelimiters(path.resolve(process.argv[3]||path.join(path.dirname(fileURLToPath(import.meta.url)),'../tts-server/models/extracted')));let words=0,groups=0;
  for(const capture of captures){
    if(capture.status<0)throw new Error('原引号阶段失败');
    const independent=buildNativeQuoteWords(capture.before,delimiter);
    if(JSON.stringify(independent)!==JSON.stringify(capture.before))throw new Error('原音节链计数不一致');
    const actual=applyNativeQuoteChain(independent,capture.groups,capture.config);words+=actual.length;groups+=capture.groups.length;
    if(JSON.stringify(actual)!==JSON.stringify(capture.after))throw new Error('原引号阶段不一致');
  }
  console.log(JSON.stringify({calls:captures.length,words,groups,matched:true,scope:'受限引号范围；原入口音素码用于独立计数'}));
}catch(error){console.error(error.message);process.exitCode=1;}
