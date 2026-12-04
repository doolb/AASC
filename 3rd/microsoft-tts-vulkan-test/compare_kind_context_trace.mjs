/** 同次对照直接邻词属性和当前类别写回；其余属性来自原DLL。 */
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {readReferenceCapture} from './reference_compare.mjs';
import {readKindContextReference} from './kind_context_reference.mjs';
import {loadNativeKindTable} from './native_kind_table.mjs';
import {getNativeKindNeighbors,getNativeKindNeighborPos,getNativeKindSecondNeighbors} from './native_kind_context.mjs';
import {loadNativePosDefinitions} from './native_pos_definitions.mjs';
import {classifyNativeKindChain} from './native_kind_current.mjs';
import {getNativeKindBoundaries} from './native_kind_boundary.mjs';
import {getNativeKindSegment,getNativeKindSegmentPos,getNativeKindSegmentAnchor} from './native_kind_segment.mjs';
import {getNativeKindPriorAttributes} from './native_kind_prior.mjs';
import {getNativeKindSecondarySkip} from './native_kind_visibility.mjs';
import {getNativeKindFollowingAttributes} from './native_kind_following.mjs';
const project=path.dirname(fileURLToPath(import.meta.url));
try{
  if(!process.argv[2])throw new Error('请提供隔离参考目录');const directory=path.resolve(process.argv[2]);readReferenceCapture(directory,{requireComplete:true});
  const models=path.resolve(process.argv[3]||path.join(project,'../tts-server/models/extracted'));
  const tables=['ZhCN','EnUS'].map((language)=>({table:loadNativeKindTable(models,language),definitions:loadNativePosDefinitions(models,language)})).filter((item)=>item.table&&item.definitions),captures=readKindContextReference(directory);
  let compared=0,unsupported=0,visibility=0,visible=0;
  for(const item of captures){
    const neighbors=getNativeKindNeighbors(item.words,item.current),secondNeighbors=getNativeKindSecondNeighbors(item.words,item.current);
    for(const id of [19,20])if(item.attributes[id].status<0||item.attributes[id].type!==1||item.attributes[id].value!==secondNeighbors[id])throw new Error('原二级邻词属性不一致');
    for(const id of [12,13])if(item.attributes[id].status<0||item.attributes[id].type!==1||item.attributes[id].value!==neighbors[id])throw new Error('原直接相邻词属性不一致');
    const choices=tables.filter(({table})=>table.byteLength===item.modelSize);if(choices.length!==1)throw new Error('原类别资源不匹配或不唯一');
    const {table,definitions}=choices[0];if(item.defaultTag!==definitions.defaultTag)throw new Error('原词性默认编号与本地资源不一致');
    const segment=getNativeKindSegment(item.words,item.current);
    for(const id of [10,11])if(item.attributes[id].status<0||item.attributes[id].type!==(id===10?0:1)||item.attributes[id].value!==segment[id])throw new Error('原句段文本或词数不一致');
    const boundaries=getNativeKindBoundaries(item.words,item.current);
    for(const id of [14,15])if(item.attributes[id].status<0||item.attributes[id].type!==0||item.attributes[id].value!==boundaries[id])throw new Error('原直接相邻词来源边界不一致');
    const words=item.words.map((word)=>{const secondarySkip=getNativeKindSecondarySkip(word);if(secondarySkip!==word.secondarySkip)throw new Error('原辅助跳过标志不一致');visibility++;if(!secondarySkip)visible++;return {...word,secondarySkip};});
    const following=getNativeKindFollowingAttributes(words,item.current,definitions);
    for(const id of [0,1,8,9])if(item.attributes[id].status<0||item.attributes[id].type!==1||item.attributes[id].value!==following[id])throw new Error('原当前词或句段后续词属性不一致');
    const prior=getNativeKindPriorAttributes(words,item.current,definitions);
    for(const id of [2,3,4,5])if(item.attributes[id].status<0||item.attributes[id].type!==1||item.attributes[id].value!==prior[id])throw new Error('原前词选择文本或词性不一致');
    const anchor=getNativeKindSegmentAnchor(item.words,item.current,definitions);
    for(const id of [6,7])if(item.attributes[id].status<0||item.attributes[id].type!==1||item.attributes[id].value!==anchor[id])throw new Error('原句段起点文本或词性不一致');
    const segmentPos=getNativeKindSegmentPos(item.words,item.current,definitions);
    if(item.attributes[18].status<0||item.attributes[18].type!==1||item.attributes[18].value!==segmentPos)throw new Error('原句段词/词性字符串不一致');
    const neighborPos=getNativeKindNeighborPos(item.words,item.current,definitions);
    for(const id of [16,17])if(item.attributes[id].status<0||item.attributes[id].type!==1||item.attributes[id].value!==neighborPos[id])throw new Error('原直接相邻词性名称不一致');
    const provider=(id)=>{
      if(id===19||id===20)return secondNeighbors[id];if(id===0||id===1||id===8||id===9)return following[id];if(id>=2&&id<=5)return prior[id];if(id===6||id===7)return anchor[id];if(id===18){if(segmentPos===null)throw Object.assign(new Error('原句段词性空值未覆盖'),{code:'NATIVE_KIND_ATTRIBUTE_UNCOVERED'});return segmentPos;}if(id===10||id===11)return segment[id];if(id===12||id===13)return neighbors[id];if(id===14||id===15)return boundaries[id];if(id===16||id===17)return neighborPos[id];const attr=item.attributes[id];
      if(!attr||attr.status<0||attr.value===null||attr.type!==table.attributeTypes[id])throw Object.assign(new Error('原上下文属性未覆盖'),{code:'NATIVE_KIND_ATTRIBUTE_UNCOVERED'});
      return attr.value;
    };
    try{
      const actual=classifyNativeKindChain(table,item.words,item.current,provider);
      if(actual.status!==item.result.status||JSON.stringify(actual.words)!==JSON.stringify(item.after))throw new Error('原分类词链写回不一致');compared++;
    }catch(error){if(!['NATIVE_KIND_ATTRIBUTE_UNCOVERED','NATIVE_KIND_CASE_UNCOVERED'].includes(error.code))throw error;unsupported++;}
  }
  console.log(JSON.stringify({calls:captures.length,visibility,visible,following:captures.length*4,prior:captures.length*4,segments:captures.length*5,neighbors:captures.length*2,secondNeighbors:captures.length*2,boundaries:captures.length*2,neighborPos:captures.length*2,compared,unsupported,matched:true,
    scope:'受限辅助标志、前词、句段及邻词上下文和单次类别词链投影；入口词字段及其余属性来自原DLL'}));
}catch(error){console.error(error.message);process.exitCode=1;}
