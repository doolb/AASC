/** 组合受限标点、引号、句尾、边界和静音词链；其余入口字段由调用方提供。 */
import { applyNativePunctuationChain } from './native_punctuation_chain.mjs';
import { applyNativeQuoteChain } from './native_quote_chain.mjs';
import { buildNativeQuoteWords } from './native_syllable_count.mjs';
import { applyNativeSentenceEnd } from './native_sentence_end.mjs';
import { applyNativeBoundaryChain } from './native_boundary_chain.mjs';
import { buildNativeSilenceEvents } from './native_silence_events.mjs';
import { applyNativeSilenceFull } from './native_silence_full.mjs';
export function applyNativePunctuationSilence(punctuation,options,quoteInput,groups,quoteConfig,delimiter,endInput,endMode,boundaryInput,language,silenceInput,config){
  const processed=applyNativePunctuationChain(punctuation,options);
  if([quoteInput,endInput,boundaryInput,silenceInput].some((items)=>items.length!==processed.length))throw new Error('跨阶段词数不一致');
  const independentQuote=buildNativeQuoteWords(quoteInput,delimiter);
  const quoteBefore=independentQuote.map((word,index)=>{
    const p=processed[index];
    if(p.kind!==word.kind||p.hasPron!==word.pronNonempty||p.state!==word.state||p.level!==word.level||p.marker!==word.marker||p.stateLocked!==word.stateLocked||p.guardB!==word.guardB)throw new Error('标点至引号状态不一致');
    return {...word,state:p.state,level:p.level,marker:p.marker,stateLocked:p.stateLocked,guardB:p.guardB};
  });
  const quoted=applyNativeQuoteChain(quoteBefore,groups,quoteConfig);
  const endBefore=endInput.map((word,index)=>{
    const p=processed[index],q=quoted[index];
    if(q.kind!==word.kind||p.skip!==word.skip||q.state!==word.state||q.level!==word.level||q.stateLocked!==word.stateLocked)throw new Error('引号至句尾状态不一致');
    return {...word,state:q.state,level:q.level,stateLocked:q.stateLocked};
  });
  const ended=applyNativeSentenceEnd(endBefore,endMode);
  const boundaryBefore=boundaryInput.map((word,index)=>{
    const q=quoted[index],last=ended[index];
    if(q.kind!==word.kind||q.pronNonempty!==word.pronNonempty||q.marker!==word.marker||last.boundary!==word.boundary||last.boundaryLocked!==word.boundaryLocked)throw new Error('句尾至边界状态不一致');
    return {...word,marker:q.marker,boundary:last.boundary};
  });
  const bounded=applyNativeBoundaryChain(boundaryBefore,language);
  const input=silenceInput.map((word,index)=>{
    const p=processed[index],q=quoted[index],last=ended[index],bound=bounded[index];
    if(last.kind!==word.kind||last.state!==word.state||last.level!==word.level||bound.boundary!==word.input?.boundary||
      bound.boundaryLocked!==word.input?.boundaryLocked||bound.strength!==word.input?.strength||last.skip!==word.skip||
      last.pronPointer!==word.pronPointer||q.marker!==word.marker||p.special!==(word.input?.special?1:0)||q.pronNonempty!==(word.input?.pronNonempty?1:0))throw new Error('边界至静音状态不一致');
    return {...word,state:last.state,level:last.level,marker:q.marker};
  });
  const events=buildNativeSilenceEvents(input,config);
  return {processed,quoted,ended,bounded,events,words:applyNativeSilenceFull(input,events)};
}
