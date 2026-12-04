/** 同次对照直接邻词属性和当前类别写回；其余属性来自原DLL。 */
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {readReferenceCapture} from './reference_compare.mjs';
import {readKindContextReference} from './kind_context_reference.mjs';
import {loadNativeKindTable} from './native_kind_table.mjs';
import {getNativeKindNeighbors} from './native_kind_context.mjs';
import {classifyNativeKindCurrent} from './native_kind_current.mjs';
const project=path.dirname(fileURLToPath(import.meta.url));
try{
  if(!process.argv[2])throw new Error('请提供隔离参考目录');const directory=path.resolve(process.argv[2]);readReferenceCapture(directory,{requireComplete:true});
  const models=path.resolve(process.argv[3]||path.join(project,'../tts-server/models/extracted'));
  const tables=['ZhCN','EnUS'].map((language)=>loadNativeKindTable(models,language)).filter(Boolean),captures=readKindContextReference(directory);
  let compared=0,unsupported=0;
  for(const item of captures){
    const neighbors=getNativeKindNeighbors(item.words,item.current);
    for(const id of [12,13])if(item.attributes[id].status<0||item.attributes[id].type!==1||item.attributes[id].value!==neighbors[id])throw new Error('原直接相邻词属性不一致');
    const choices=tables.filter((table)=>table.byteLength===item.modelSize);if(choices.length!==1)throw new Error('原类别资源不匹配或不唯一');
    const table=choices[0],provider=(id)=>{
      if(id===19)return 'W';if(id===12||id===13)return neighbors[id];const attr=item.attributes[id];
      if(!attr||attr.status<0||attr.value===null||attr.type!==table.attributeTypes[id])throw Object.assign(new Error('原上下文属性未覆盖'),{code:'NATIVE_KIND_ATTRIBUTE_UNCOVERED'});
      return attr.value;
    };
    try{
      const actual=classifyNativeKindCurrent(table,item.words[item.current],provider);
      if(JSON.stringify(actual)!==JSON.stringify(item.result))throw new Error('原当前词类别或子类不一致');compared++;
    }catch(error){if(!['NATIVE_KIND_ATTRIBUTE_UNCOVERED','NATIVE_KIND_CASE_UNCOVERED'].includes(error.code))throw error;unsupported++;}
  }
  console.log(JSON.stringify({calls:captures.length,neighbors:captures.length*2,compared,unsupported,matched:true,
    scope:'独立直接邻词和当前类别投影；其余上下文属性来自原DLL，未覆盖前词子类联动'}));
}catch(error){console.error(error.message);process.exitCode=1;}
