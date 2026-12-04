/** 逐词对照原引号范围阶段。 */
import path from 'node:path';
import { readReferenceCapture } from './reference_compare.mjs';
import { readQuoteChainReference } from './quote_chain_reference.mjs';
import { applyNativeQuoteChain } from './native_quote_chain.mjs';
try{
  if(!process.argv[2])throw new Error('请提供隔离参考目录');
  const directory=path.resolve(process.argv[2]);readReferenceCapture(directory,{requireComplete:true});
  const captures=readQuoteChainReference(directory);let words=0,groups=0;
  for(const capture of captures){
    if(capture.status<0)throw new Error('原引号阶段失败');
    const actual=applyNativeQuoteChain(capture.before,capture.groups,capture.config);words+=actual.length;groups+=capture.groups.length;
    if(JSON.stringify(actual)!==JSON.stringify(capture.after))throw new Error('原引号阶段不一致');
  }
  console.log(JSON.stringify({calls:captures.length,words,groups,matched:true,scope:'受限引号范围；范围与音节来自原入口'}));
}catch(error){console.error(error.message);process.exitCode=1;}
