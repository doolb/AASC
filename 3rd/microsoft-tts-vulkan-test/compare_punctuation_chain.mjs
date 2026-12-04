/** 比较原标点阶段调用前后可观察词字段。 */
import path from 'node:path';
import { readReferenceCapture } from './reference_compare.mjs';
import { readPunctuationChainReference } from './punctuation_chain_reference.mjs';
import { applyNativePunctuationChain } from './native_punctuation_chain.mjs';
try {
  if (!process.argv[2]) throw new Error('请提供隔离参考目录');
  const directory=path.resolve(process.argv[2]);readReferenceCapture(directory,{requireComplete:true});
  const captures=readPunctuationChainReference(directory);let words=0;
  for(const capture of captures){
    if(capture.status<0)throw new Error('原标点阶段失败');
    const actual=applyNativePunctuationChain(capture.before,capture.options);words+=actual.length;
    if(JSON.stringify(actual)!==JSON.stringify(capture.after))throw new Error('原标点词链字段不一致');
  }
  console.log(JSON.stringify({calls:captures.length,words,matched:true,scope:'受限原词对象标点阶段；不代表完整上游或韵律'}));
} catch(error){console.error(error.message);process.exitCode=1;}
