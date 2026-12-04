/** 对照原分类器在受控词链上的全部类别与子类写回。 */
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {readReferenceCapture} from './reference_compare.mjs';
import {readKindWritebackReference,nativeKindWritebackSample} from './kind_writeback_reference.mjs';
import {loadNativeKindTable} from './native_kind_table.mjs';
import {classifyNativeKindChain} from './native_kind_current.mjs';
const project=path.dirname(fileURLToPath(import.meta.url));
try{
  if(!process.argv[2])throw new Error('请提供隔离参考目录');const directory=path.resolve(process.argv[2]);readReferenceCapture(directory,{requireComplete:true});
  const reference=readKindWritebackReference(directory),language=reference.mode?'EnUS':'ZhCN';
  const table=loadNativeKindTable(path.resolve(process.argv[3]||path.join(project,'../tts-server/models/extracted')),language);
  if(!table||table.count!==reference.keys||table.byteLength!==reference.size||table.lookup('__AASC_UNKNOWN_KEY__')>=0)throw new Error('原类别资源与参考不匹配');
  for(let i=0;i<reference.results.length;i++){
    const {words,current,variant}=nativeKindWritebackSample(i,table),provider=(id)=>table.attributeTypes[id]===0?variant:variant?'x':'';
    const actual=classifyNativeKindChain(table,words,current,provider),word=actual.words[current],result={status:actual.status,kind:word.kind,subtype:word.subtype,previousSubtype:current?actual.words[current-1].subtype:7};
    if(JSON.stringify(result)!==JSON.stringify(reference.results[i]))throw new Error(`原分类写回不一致：样本 ${i}`);
  }
  console.log(JSON.stringify({language,cases:reference.results.length,matched:true,scope:'原资源键与受控词链；真实上游词状态生成尚未覆盖'}));
}catch(error){console.error(error.message);process.exitCode=1;}
