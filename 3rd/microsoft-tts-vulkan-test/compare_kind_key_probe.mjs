/** 对照原词类别表的一级键索引；不代表上下文判定。 */
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {readReferenceCapture} from './reference_compare.mjs';
import {readKindKeyReference} from './kind_key_reference.mjs';
import {loadNativeKindTable} from './native_kind_table.mjs';
const project=path.dirname(fileURLToPath(import.meta.url));
try{
  if(!process.argv[2])throw new Error('请提供隔离参考目录');const directory=path.resolve(process.argv[2]);readReferenceCapture(directory,{requireComplete:true});
  const reference=readKindKeyReference(directory),models=path.resolve(process.argv[3]||path.join(project,'../tts-server/models/extracted'));
  const matches=['ZhCN','EnUS'].map((language)=>({language,table:loadNativeKindTable(models,language)})).filter(({table})=>table&&table.count===reference.keys&&table.byteLength===reference.size);
  if(matches.length!==1)throw new Error('原一级键资源不匹配或不唯一');
  const {language,table}=matches[0];if(reference.mode===1&&language!=='EnUS')throw new Error('人工英文资源模式不符');
  for(let i=0;i<reference.results.length;i++){
    let input='';if(i<table.count*3){const key=table.keyAt(Math.floor(i/3));input=i%3===0?key:i%3===1?key+'x':key.slice(0,-1);}
    else if(i===table.count*3+1)input='\uffff';
    if(table.lookup(input)!==reference.results[i])throw new Error(`原一级键不一致：样本 ${i}`);
  }
  console.log(JSON.stringify({language,artificial:reference.mode===1,keys:table.count,cases:reference.results.length,matched:true,scope:'词类别表一级键；未覆盖规则和上下文'}));
}catch(error){console.error(error.message);process.exitCode=1;}
