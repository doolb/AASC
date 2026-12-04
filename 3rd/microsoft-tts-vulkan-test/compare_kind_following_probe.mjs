/** 对照原句段后续可读词函数与独立实现。 */
import path from 'node:path';
import {readReferenceCapture} from './reference_compare.mjs';
import {readKindFollowingReference,nativeKindFollowingSample} from './kind_following_reference.mjs';
import {getNativeKindFollowingIndex} from './native_kind_following.mjs';
try{
  if(!process.argv[2])throw new Error('请提供隔离参考目录');const directory=path.resolve(process.argv[2]);readReferenceCapture(directory,{requireComplete:true});
  const observed=readKindFollowingReference(directory);
  for(let i=0;i<observed.length;i++){const {words,current}=nativeKindFollowingSample(i);if(getNativeKindFollowingIndex(words,current)!==observed[i])throw new Error(`原句段后续词不一致：样本 ${i}`);}
  console.log(JSON.stringify({cases:observed.length,matched:true,scope:'人工词链及词组；词状态与跳过入口生成仍未覆盖'}));
}catch(error){console.error(error.message);process.exitCode=1;}
