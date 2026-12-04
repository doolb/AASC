/** 对照原句段起点函数的人工词链。 */
import path from 'node:path';
import {readReferenceCapture} from './reference_compare.mjs';
import {readKindSegmentReference} from './kind_segment_reference.mjs';
import {nativeKindSegmentSample} from './kind_segment_samples.mjs';
import {getNativeKindSegment} from './native_kind_segment.mjs';
try{
  if(!process.argv[2])throw new Error('请提供隔离参考目录');const directory=path.resolve(process.argv[2]);readReferenceCapture(directory,{requireComplete:true});
  const observed=readKindSegmentReference(directory);for(let i=0;i<observed.length;i++){const {words,current}=nativeKindSegmentSample(i);if((getNativeKindSegment(words,current).start??-1)!==observed[i])throw new Error(`原类别句段起点不一致：样本 ${i}`);}
  console.log(JSON.stringify({cases:observed.length,matched:true,scope:'人工词链句段起点；词类别和词组构造尚未覆盖'}));
}catch(error){console.error(error.message);process.exitCode=1;}
