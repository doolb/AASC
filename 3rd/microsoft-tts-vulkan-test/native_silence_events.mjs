/** 从阶段入口词字段和配置构造受限时长事件。 */
import { nativeSilenceCandidates } from './native_silence_candidates.mjs';
import { resolveNativeSilenceDuration } from './native_silence_duration.mjs';
export function buildNativeSilenceEvents(words,config){
  const candidates=nativeSilenceCandidates(words);
  for(const item of words){
    if(!item.input||typeof item.input.pronNonempty!=='boolean'||typeof item.input.special!=='boolean'||
        (item.pronPointer===0&&item.input.pronNonempty))throw new Error('原静音入口字段不一致');
  }
  return candidates.map((source)=>{
    const item=words[source],input=item.input;
    if(!input||typeof input.pronNonempty!=='boolean'||typeof input.special!=='boolean'||item.linked!==0)throw new Error('原静音事件输入未覆盖');
    const word={explicitDuration:input.explicitDuration,level:item.level,overrideFlag:input.overrideFlag,hasAttribute:input.hasAttribute,parent:input.parent};
    const remaining=words.slice(source+1).map((next)=>{
      if(!next.input||typeof next.input.pronNonempty!=='boolean'||typeof next.input.special!=='boolean')throw new Error('原后续词字段未覆盖');
      return {kind:next.kind,hasPron:(next.kind===0||next.kind===4)?next.input.pronNonempty:false,special:next.input.special};
    });
    const first=remaining.find((next)=>(next.kind!==0&&next.kind!==4)||next.hasPron);
    return {source,word,config,result:resolveNativeSilenceDuration(word,config),hasMarker:false,following:first?[first]:[]};
  });
}
