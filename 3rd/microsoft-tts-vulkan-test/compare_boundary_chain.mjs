/** 对照原标点边界赋值阶段。 */
import path from 'node:path';
import { readReferenceCapture } from './reference_compare.mjs';
import { readBoundaryChainReference } from './boundary_chain_reference.mjs';
import { applyNativeBoundaryChain } from './native_boundary_chain.mjs';
try{
  if(!process.argv[2])throw new Error('请提供隔离参考目录');
  const directory=path.resolve(process.argv[2]);readReferenceCapture(directory,{requireComplete:true});
  const captures=readBoundaryChainReference(directory);let words=0;
  for(const capture of captures){
    if(capture.status<0)throw new Error('原边界阶段失败');
    const actual=applyNativeBoundaryChain(capture.before,capture.language);words+=actual.length;
    if(JSON.stringify(actual)!==JSON.stringify(capture.after))throw new Error('原边界阶段不一致');
  }
  console.log(JSON.stringify({calls:captures.length,words,matched:true,scope:'受限边界码与强度；不代表完整原阶段副作用'}));
}catch(error){console.error(error.message);process.exitCode=1;}
