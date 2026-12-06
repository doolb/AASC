/** 对照受控人工属性与常量的原类别谓词。 */
import path from 'node:path';
import {readReferenceCapture} from './reference_compare.mjs';
import {readKindPredicateReference} from './kind_predicate_reference.mjs';
import {kindPredicateValues,kindPredicateOperators,kindPredicateNumbers} from './kind_predicate_samples.mjs';
import {applyNativeKindPredicate} from './native_kind_predicate.mjs';
try{
  if(!process.argv[2])throw new Error('请提供隔离参考目录');const directory=path.resolve(process.argv[2]);readReferenceCapture(directory,{requireComplete:true});
  const observed=readKindPredicateReference(directory);let index=0;
  for(const op of observed.operators)for(const value of kindPredicateValues)for(const constant of kindPredicateValues){
    if(applyNativeKindPredicate(op,value,constant)!==observed[index])throw new Error(`原谓词不一致：样本 ${index}`);
    index++;
  }
  for(const op of observed.numericOperators)for(const value of kindPredicateNumbers)for(const constant of kindPredicateNumbers){
    if(applyNativeKindPredicate(op,value,constant)!==observed[index++])throw new Error(`原数字谓词不一致：样本 ${index-1}`);
  }
  console.log(JSON.stringify({cases:index,compared:index,unsupported:0,matched:true,scope:'原C locale人工字符串/数值谓词；原上下文及最终词类别另行对照'}));
}catch(error){console.error(error.message);process.exitCode=1;}
