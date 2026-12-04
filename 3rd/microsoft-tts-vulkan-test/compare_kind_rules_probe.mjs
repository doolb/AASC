/** 按人工属性对照原类别候选规则顺序与结果；未覆盖真实上下文。 */
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {readReferenceCapture} from './reference_compare.mjs';
import {readKindRulesReference} from './kind_rules_reference.mjs';
import {loadNativeKindTable} from './native_kind_table.mjs';
import {buildNativeKindRuleSample} from './kind_rule_samples.mjs';
const project=path.dirname(fileURLToPath(import.meta.url));
try{
  if(!process.argv[2])throw new Error('请提供隔离参考目录');const directory=path.resolve(process.argv[2]);readReferenceCapture(directory,{requireComplete:true});
  const reference=readKindRulesReference(directory),models=path.resolve(process.argv[3]||path.join(project,'../tts-server/models/extracted'));
  const matches=['ZhCN','EnUS'].map((language)=>({language,table:loadNativeKindTable(models,language)})).filter(({table})=>table&&table.count===reference.keys&&table.byteLength===reference.size);
  if(matches.length!==1)throw new Error('原类别资源不匹配或不唯一');const {language,table}=matches[0];
  if(reference.mode===1&&language!=='EnUS')throw new Error('人工英文资源模式不符');
  let index=0;
  for(let key=0;key<table.count;key++)for(let variant=0;variant<table.rulesAt(key).length+2;variant++){
    const sample=reference.results[index++];if(!sample||sample.key!==key||sample.variant!==variant)throw new Error('类别规则样本顺序不符');
    const properties=buildNativeKindRuleSample(table,key,variant),result=table.findRule(key,(attribute)=>properties[attribute]);
    if((result?.index??-1)!==sample.index||(result?.value??0)!==sample.value)throw new Error(`原类别规则不一致：样本 ${index-1}`);
  }
  if(index!==reference.results.length)throw new Error('类别规则样本数量不符');
  console.log(JSON.stringify({language,artificial:reference.mode===1,keys:table.count,cases:index,matched:true,scope:'人工属性的规则优先级与结果；未覆盖真实上下文和词类别写回'}));
}catch(error){console.error(error.message);process.exitCode=1;}
