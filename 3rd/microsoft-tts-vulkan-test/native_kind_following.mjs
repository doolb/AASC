/** 原句段后续可读词与当前词上下文；词对象仍由上游提供。 */
import {getNativeKindSegment} from './native_kind_segment.mjs';
import {getNativeKindPosName} from './native_kind_context.mjs';
export function getNativeKindFollowingIndex(words,index){
  const {start}=getNativeKindSegment(words,index);
  if(words.some((word)=>![0,1].includes(word.secondarySkip)))throw new Error('原词辅助跳过标志无效');
  if(start===null)return null;
  for(let i=start+1;i<words.length;i++)if(words[i].secondarySkip===0&&words[i].kind===0&&i!==index)return i;
  return null;
}
export function getNativeKindFollowingAttributes(words,index,definitions){
  const next=getNativeKindFollowingIndex(words,index),word=next===null?null:words[next];
  if(!definitions||!Number.isInteger(definitions.defaultTag))throw new Error('原词性定义无效');
  return Object.freeze({0:words[index].text,1:getNativeKindPosName(definitions,words[index].tag),8:word?.text??'',9:getNativeKindPosName(definitions,word===null?definitions.defaultTag:word.tag)});
}
