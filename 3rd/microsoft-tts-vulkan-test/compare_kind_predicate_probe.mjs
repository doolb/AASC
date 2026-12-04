/** 对照受控人工属性与常量的原类别谓词。 */
import path from 'node:path';
import {readReferenceCapture} from './reference_compare.mjs';
import {readKindPredicateReference} from './kind_predicate_reference.mjs';
import {kindPredicateValues,kindPredicateOperators,kindPredicateNumbers} from './kind_predicate_samples.mjs';
import {applyNativeKindPredicate} from './native_kind_predicate.mjs';
try{
  if(!process.argv[2])throw new Error('请提供隔离参考目录');const directory=path.resolve(process.argv[2]);readReferenceCapture(directory,{requireComplete:true});
  const observed=readKindPredicateReference(directory);let index=0;
  for(const op of kindPredicateOperators)for(const value of kindPredicateValues)for(const constant of kindPredicateValues){
    if(applyNativeKindPredicate(op,value,constant)!==observed[index++])throw new Error(`原谓词不一致：样本 ${index-1}`);
  }
  for(const value of kindPredicateNumbers)for(const constant of kindPredicateNumbers){
    if(applyNativeKindPredicate(1,value,constant)!==observed[index++])throw new Error(`原数字谓词不一致：样本 ${index-1}`);
  }
  console.log(JSON.stringify({cases:index,matched:true,scope:'人工ASCII/数字谓词；未覆盖非ASCII大小写、原上下文和最终词类别'}));
}catch(error){console.error(error.message);process.exitCode=1;}
