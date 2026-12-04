/** 对照原辅助跳过函数与独立受限投影。 */
import path from 'node:path';
import {readReferenceCapture} from './reference_compare.mjs';
import {readKindVisibilityReference,nativeKindVisibilitySample} from './kind_visibility_reference.mjs';
import {getNativeKindSecondarySkip} from './native_kind_visibility.mjs';
try{
  if(!process.argv[2])throw new Error('请提供隔离参考目录');const directory=path.resolve(process.argv[2]);readReferenceCapture(directory,{requireComplete:true});
  const observed=readKindVisibilityReference(directory);
  for(let i=0;i<observed.length;i++)if(getNativeKindSecondarySkip(nativeKindVisibilitySample(i))!==observed[i])throw new Error(`原辅助跳过标志不一致：样本 ${i}`);
  console.log(JSON.stringify({cases:observed.length,matched:true,scope:'人工来源链与发音入口；入口生成仍未覆盖'}));
}catch(error){console.error(error.message);process.exitCode=1;}
