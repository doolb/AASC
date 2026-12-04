/** 对照原句尾回退阶段。 */
import path from 'node:path';
import { readReferenceCapture } from './reference_compare.mjs';
import { readSentenceEndReference } from './sentence_end_reference.mjs';
import { applyNativeSentenceEnd } from './native_sentence_end.mjs';
try{
  if(!process.argv[2])throw new Error('请提供隔离参考目录');
  const directory=path.resolve(process.argv[2]);readReferenceCapture(directory,{requireComplete:true});
  const captures=readSentenceEndReference(directory);let words=0;
  for(const capture of captures){
    if(capture.status<0)throw new Error('原句尾阶段失败');
    const actual=applyNativeSentenceEnd(capture.before,capture.mode);words+=actual.length;
    if(JSON.stringify(actual)!==JSON.stringify(capture.after))throw new Error('原句尾阶段不一致');
  }
  console.log(JSON.stringify({calls:captures.length,words,matched:true,scope:'受限原句尾回退；不代表完整韵律'}));
}catch(error){console.error(error.message);process.exitCode=1;}
