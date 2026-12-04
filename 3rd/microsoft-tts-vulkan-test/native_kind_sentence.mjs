/** 从受限原入口词链连续生成上下文并分类；上游词对象与拆段尚未复刻。 */
import {getNativeKindNeighbors,getNativeKindNeighborPos,getNativeKindSecondNeighbors} from './native_kind_context.mjs';
import {getNativeKindBoundaries} from './native_kind_boundary.mjs';
import {getNativeKindSegment,getNativeKindSegmentPos,getNativeKindSegmentAnchor} from './native_kind_segment.mjs';
import {getNativeKindPriorAttributes} from './native_kind_prior.mjs';
import {getNativeKindFollowingAttributes} from './native_kind_following.mjs';
import {getNativeKindSecondarySkip} from './native_kind_visibility.mjs';
import {classifyNativeKindChain} from './native_kind_current.mjs';
const invalid=()=>new Error('连续类别词链入口无效或未覆盖');
export function classifyNativeKindSentence(table,definitions,initialWords){
  if(!table||!definitions||!Array.isArray(initialWords)||!initialWords.length||initialWords.length>1024||
    initialWords.some((word)=>!word||![0,1].includes(word.kind)||word.groupFirst!==-1||word.normalSkip!==0||word.sourceSpanNodes!==0||word.pronNonempty!==0))throw invalid();
  let words=initialWords.map((word)=>({...word}));const steps=[];
  for(let current=0;current<words.length;current++){
    words=words.map((word)=>({...word,secondarySkip:getNativeKindSecondarySkip(word)}));
    const segment=getNativeKindSegment(words,current),attrs={
      ...getNativeKindFollowingAttributes(words,current,definitions),...getNativeKindPriorAttributes(words,current,definitions),
      ...getNativeKindSegmentAnchor(words,current,definitions),10:segment[10],11:segment[11],
      ...getNativeKindNeighbors(words,current),...getNativeKindBoundaries(words,current),...getNativeKindNeighborPos(words,current,definitions),
      18:getNativeKindSegmentPos(words,current,definitions),...getNativeKindSecondNeighbors(words,current)
    };
    const provider=(id)=>{
      const value=attrs[id];if(value===undefined||value===null||typeof value!==(table.attributeTypes[id]===0?'number':'string'))throw Object.assign(new Error('原类别上下文属性未覆盖'),{code:'NATIVE_KIND_ATTRIBUTE_UNCOVERED'});
      return value;
    };
    const result=classifyNativeKindChain(table,words,current,provider);
    steps.push({current,status:result.status,attributes:attrs,words:result.words});
    words=words.map((word,index)=>({...word,...result.words[index]}));
  }
  return {steps,words};
}
