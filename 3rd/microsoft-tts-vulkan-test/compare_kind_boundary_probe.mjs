/** 对照原类别来源边界函数的人工词对象。 */
import path from 'node:path';
import {readReferenceCapture} from './reference_compare.mjs';
import {readKindBoundaryReference} from './kind_boundary_reference.mjs';
import {nativeKindBoundarySample} from './kind_boundary_samples.mjs';
import {nativeKindBoundary} from './native_kind_boundary.mjs';
try{
  if(!process.argv[2])throw new Error('请提供隔离参考目录');const directory=path.resolve(process.argv[2]);readReferenceCapture(directory,{requireComplete:true});
  const observed=readKindBoundaryReference(directory);for(let i=0;i<observed.length;i++)if(nativeKindBoundary(...nativeKindBoundarySample(i))!==observed[i])throw new Error(`原类别来源边界不一致：样本 ${i}`);
  console.log(JSON.stringify({cases:observed.length,matched:true,scope:'人工词对象的来源边界；字段构造尚未覆盖'}));
}catch(error){console.error(error.message);process.exitCode=1;}
