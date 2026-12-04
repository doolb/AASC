/** 按原拆段从初态独立连续分类，与每次原上下文及词状态对照。 */
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {readReferenceCapture} from './reference_compare.mjs';
import {readKindContextReference} from './kind_context_reference.mjs';
import {loadNativeKindTable} from './native_kind_table.mjs';
import {loadNativePosDefinitions} from './native_pos_definitions.mjs';
import {classifyNativeKindSentence} from './native_kind_sentence.mjs';
import {getNativeKindSecondarySkip} from './native_kind_visibility.mjs';
const project=path.dirname(fileURLToPath(import.meta.url));
try{
  if(!process.argv[2])throw new Error('请提供隔离参考目录');const directory=path.resolve(process.argv[2]);readReferenceCapture(directory,{requireComplete:true});
  const models=path.resolve(process.argv[3]||path.join(project,'../tts-server/models/extracted'));
  const tables=['ZhCN','EnUS'].map((lang)=>({table:loadNativeKindTable(models,lang),definitions:loadNativePosDefinitions(models,lang)})).filter((x)=>x.table&&x.definitions);
  const captures=readKindContextReference(directory),groups=[];
  for(const item of captures){if(item.current===0)groups.push([]);if(!groups.length)throw new Error('原参考缺少词链首调用');groups.at(-1).push(item);}
  let calls=0,states=0,attributes=0;
  for(const group of groups){
    const first=group[0],choices=tables.filter(({table})=>table.byteLength===first.modelSize);if(choices.length!==1)throw new Error('原类别资源不唯一');
    const {table,definitions}=choices[0];if(first.defaultTag!==definitions.defaultTag||group.length!==first.words.length)throw new Error('原词链不完整或默认词性不符');
    const projected=classifyNativeKindSentence(table,definitions,first.words);
    for(let i=0;i<group.length;i++){
      const ref=group[i],step=projected.steps[i];if(ref.current!==i||ref.modelSize!==first.modelSize||ref.defaultTag!==first.defaultTag||ref.words.length!==first.words.length)throw new Error('原词链调用顺序不完整');
      const stable=({kind,subtype,secondarySkip,...rest})=>rest;
      const before=ref.words.map(({kind,subtype})=>({kind,subtype})),expected=i===0?first.words.map(({kind,subtype})=>({kind,subtype})):projected.steps[i-1].words;
      if(JSON.stringify(before)!==JSON.stringify(expected))throw new Error('原词链前后状态不连续');
      for(let j=0;j<ref.words.length;j++){
        if(JSON.stringify(stable(ref.words[j]))!==JSON.stringify(stable(first.words[j])))throw new Error('原词链入口字段发生变化');
        if(ref.words[j].secondarySkip!==getNativeKindSecondarySkip(ref.words[j]))throw new Error('原辅助跳过标志不一致');
      }
      if(step.status!==ref.result.status||JSON.stringify(step.words)!==JSON.stringify(ref.after))throw new Error('原连续分类词状态不一致');
      for(let id=0;id<=20;id++)if(ref.attributes[id].status<0||ref.attributes[id].value!==step.attributes[id])throw new Error(`原连续分类上下文不一致：属性 ${id}`);
      calls++;states+=step.words.length;attributes+=21;
    }
  }
  console.log(JSON.stringify({groups:groups.length,calls,states,attributes,matched:true,scope:'原拆段及受限原入口字段上的连续词链分类；上游词对象与拆段尚未独立生成'}));
}catch(error){console.error(error.message);process.exitCode=1;}
