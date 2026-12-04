/** 对照原两个类别前词选择函数的人工词链。 */
import path from 'node:path';
import {readReferenceCapture} from './reference_compare.mjs';
import {readKindPriorReference} from './kind_prior_reference.mjs';
import {nativeKindPriorSample} from './kind_prior_samples.mjs';
import {getNativeKindPriorIndices} from './native_kind_prior.mjs';
try{
  if(!process.argv[2])throw new Error('请提供隔离参考目录');const directory=path.resolve(process.argv[2]);readReferenceCapture(directory,{requireComplete:true});
  const observed=readKindPriorReference(directory);for(let i=0;i<observed.length;i++){const {words,current}=nativeKindPriorSample(i);if(JSON.stringify(getNativeKindPriorIndices(words,current))!==JSON.stringify(observed[i]))throw new Error(`原类别前词不一致：样本 ${i}`);}
  console.log(JSON.stringify({cases:observed.length,matched:true,scope:'人工词链前词选择；辅助跳过标志生成尚未覆盖'}));
}catch(error){console.error(error.message);process.exitCode=1;}
