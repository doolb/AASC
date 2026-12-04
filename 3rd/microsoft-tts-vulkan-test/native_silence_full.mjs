/** 从已进入原时长函数的事件，重建受限静音词链。 */
import { resolveNativeSilenceDuration } from './native_silence_duration.mjs';
import { selectNativeSilenceAction } from './native_silence_action.mjs';
import { nativeSilenceCandidates } from './native_silence_candidates.mjs';
export function applyNativeSilenceFull(words,events){
  if(!Array.isArray(words)||!words.length||words.length>1024||!Array.isArray(events)||events.length>1024)throw new Error('原静音词链输入无效');
  const sources=words.map((word,index)=>{
    if(!word||word.id!==index||word.owner!==-1||word.linked!==0||!Number.isInteger(word.kind)||!Number.isInteger(word.state)||!Number.isInteger(word.level)||!Number.isInteger(word.duration)||typeof word.text!=='string')throw new Error('原静音词对象未覆盖');
    const {input,...source}=word;
    return source;
  });
  const candidates=nativeSilenceCandidates(sources);
  if(JSON.stringify(candidates)!==JSON.stringify(events.map((event)=>event.source)))throw new Error('原静音候选与调用顺序不一致，当前上下文未覆盖');
  const inserted=new Map();
  for(const event of events){
    if(!event||!Number.isInteger(event.source)||event.source<0||event.source>=sources.length||event.hasMarker||inserted.has(event.source))throw new Error('原静音事件未覆盖');
    const source=sources[event.source];if(source.level!==event.word.level)throw new Error('原静音源词等级不一致');
    const duration=resolveNativeSilenceDuration(event.word,event.config);
    if(duration!==event.result)throw new Error('原静音事件时长不一致');
    const action=selectNativeSilenceAction(duration,false,event.following);
    if(action==='insert'){
      source.linked=1;
      inserted.set(event.source,{id:-1,owner:event.source,kind:3,state:source.state,level:source.level,duration,linked:0,skip:1,pronPointer:1,language:source.language,marker:0,text:'0020'});
    } else if(action!=='none')throw new Error('原静音动作未覆盖');
  }
  return sources.flatMap((source)=>inserted.has(source.id)?[source,inserted.get(source.id)]:[source]);
}
