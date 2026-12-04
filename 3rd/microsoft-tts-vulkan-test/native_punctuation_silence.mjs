/** 组合受限标点、句尾、边界和静音词链；其余入口字段由调用方提供。 */
import { applyNativePunctuationChain } from './native_punctuation_chain.mjs';
import { applyNativeSentenceEnd } from './native_sentence_end.mjs';
import { applyNativeBoundaryChain } from './native_boundary_chain.mjs';
import { buildNativeSilenceEvents } from './native_silence_events.mjs';
import { applyNativeSilenceFull } from './native_silence_full.mjs';
export function applyNativePunctuationSilence(punctuation,options,endInput,endMode,boundaryInput,language,silenceInput,config){
  const processed=applyNativePunctuationChain(punctuation,options);
  if(processed.length!==endInput.length||processed.length!==boundaryInput.length||processed.length!==silenceInput.length)throw new Error('跨阶段词数不一致');
  const endBefore=endInput.map((word,index)=>{
    const p=processed[index];
    if(p.kind!==word.kind||p.skip!==word.skip||p.state!==word.state||p.level!==word.level||p.stateLocked!==word.stateLocked)throw new Error('标点至句尾状态不一致');
    return {...word,state:p.state,level:p.level};
  });
  const ended=applyNativeSentenceEnd(endBefore,endMode);
  const boundaryBefore=boundaryInput.map((word,index)=>{
    const p=processed[index],last=ended[index];
    if(p.kind!==word.kind||p.hasPron!==word.pronNonempty||p.marker!==word.marker||last.boundary!==word.boundary||last.boundaryLocked!==word.boundaryLocked)throw new Error('句尾至边界状态不一致');
    return {...word,marker:p.marker,boundary:last.boundary};
  });
  const bounded=applyNativeBoundaryChain(boundaryBefore,language);
  const input=silenceInput.map((word,index)=>{
    const p=processed[index],last=ended[index],bound=bounded[index];
    if(last.kind!==word.kind||last.state!==word.state||last.level!==word.level||bound.boundary!==word.input?.boundary||
      bound.boundaryLocked!==word.input?.boundaryLocked||bound.strength!==word.input?.strength||last.skip!==word.skip||
      last.pronPointer!==word.pronPointer||p.marker!==word.marker||p.special!==(word.input?.special?1:0)||p.hasPron!==(word.input?.pronNonempty?1:0))throw new Error('边界至静音状态不一致');
    return {...word,state:last.state,level:last.level,marker:p.marker};
  });
  const events=buildNativeSilenceEvents(input,config);
  return {processed,ended,bounded,events,words:applyNativeSilenceFull(input,events)};
}
