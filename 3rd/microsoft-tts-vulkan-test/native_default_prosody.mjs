import {projectNativeSsmlBreaks} from './native_ssml_prosody.mjs';
/** 原普通晓晓模板的韵律与静音连接；仅在显式 SSML 上下文中接收停顿锁和结构属性。 */
import {applyNativePunctuationChain}from'./native_punctuation_chain.mjs';
import {applyNativeQuoteChain}from'./native_quote_chain.mjs';
import {applyNativeSentenceEnd}from'./native_sentence_end.mjs';
import {applyNativeBreakFlag,applyNativeGroupBind}from'./native_break_preprocess.mjs';
import{buildNativeQuoteRanges}from'./native_quote_ranges.mjs';
import{isNativeNormalizedHanAttribute}from'./native_normalized_origins.mjs';
import{buildNativeSilenceEvents}from'./native_silence_events.mjs';
import{applyNativeSilenceFull}from'./native_silence_full.mjs';
const invalid=()=>new Error('默认中文韵律入口无效或未覆盖');
export function projectNativeDefaultProsody(classified,syllables,{normalizedOrigins=false,quotePatterns=[],silenceConfig=null,ssmlContext=null}={}){
  if(!Array.isArray(classified)||!classified.length||classified.length>512||!Array.isArray(syllables)||syllables.length!==classified.length)throw invalid();
  const prefix={kind:3,subtype:-1,skip:1,special:0,attributeType:-1,guardA:0,guardB:0,hasPron:1,state:5,level:7,marker:0,stateLocked:0};
  let lexical=classified.map((word,index)=>{
    if(!word||![0,1].includes(word.kind)||!Number.isInteger(word.subtype)||word.subtype<0||word.subtype>8||word.normalSkip!==0||word.sourceSpanNodes!==0||word.groupFirst!==-1||word.scope||(![null,'WhiteListNER'].includes(word.attribute)&&!(normalizedOrigins===true&&word.normalizedOrigin===true&&isNativeNormalizedHanAttribute(word.attribute)))||!Number.isInteger(syllables[index])||syllables[index]<0||syllables[index]>127||word.kind===1&&syllables[index]!==0||word.kind===0&&syllables[index]===0&&!/^[\p{P}\p{S}]+$/u.test(word.text)&&word.fcsSilent!==true)throw invalid();
    const hasInlineBreak=Number.isInteger(word.inlineBreakMs)&&word.inlineBreakMs>0;
    return {kind:word.kind,subtype:word.kind===1?word.subtype:-1,skip:0,special:0,attributeType:word.kind===0?0:-1,guardA:Number(normalizedOrigins===true&&word.normalizedContinues===true&&!hasInlineBreak),guardB:0,hasPron:Number(syllables[index]>0),state:2,level:0,marker:0,stateLocked:0,hasBreakFlag:Number(hasInlineBreak)};
  });
  let ssmlSilenceEvents=[],ssmlAcousticBreaks=null;
  const ssmlMarkers=new Map();
  if(ssmlContext!==null){
    const projected=projectNativeSsmlBreaks(ssmlContext.nodes,lexical.map((word,index)=>({...word,start:ssmlContext.starts[index],lexicalIndex:index})),{styleConfig:ssmlContext.styleConfig??new Map()});
    lexical=projected.words.filter(word=>word.lexicalIndex!==undefined);
    ssmlSilenceEvents=projected.silenceEvents;
    ssmlAcousticBreaks=new Map();
    const timedSources=new Set(ssmlSilenceEvents.map(event=>event.source));
    let previous=null;
    for(const [source,word] of projected.words.entries()){
      if(word.lexicalIndex!==undefined){if(word.hasPron)previous=word;continue;}
      // 显式停顿的静音词属于声学词边界。none 保留普通词界，其余静音投影成 br3；
      // strength 的原 state/level/锁仍保留在词链，不能用声学 br 编号替代。
      const none=word.explicitBreak.strength===-1&&!timedSources.has(source);
      if(!none){const owner=previous?.lexicalIndex??-1,markers=ssmlMarkers.get(owner)??[];markers.push(word);ssmlMarkers.set(owner,markers);}
      if(previous===null)continue;
      ssmlAcousticBreaks.set(previous.lexicalIndex,none?1:3);
      if(!none)previous.hasBreakFlag=1;
    }
  }
  const initialSilenceIndex=syllables.findIndex(count=>count>0);if(initialSilenceIndex<0)throw invalid();
  // 原第1次0fb704在首可读词前插首静音，并在每个带 TN [break=Nms] 标记的词后插句中 kind=3 静音词。
  const inlineSilence=()=>({kind:3,subtype:-1,skip:1,special:0,attributeType:-1,guardA:0,guardB:0,hasPron:1,state:2,level:0,marker:0,stateLocked:0,hasBreakFlag:0});
  const initial=[],syllableSequence=[],quoteWords=[],stage0SilenceSet=new Set(),stage0Silences=[];
  const appendSsmlSilences=owner=>{
    for(const marker of ssmlMarkers.get(owner)??[]){
      stage0SilenceSet.add(initial.length);stage0Silences.push(initial.length);
      initial.push({...inlineSilence(),explicitDuration:marker.explicitDuration,duration:marker.duration});
      syllableSequence.push(1);quoteWords.push({kind:3,text:' '});
    }
  };
  appendSsmlSilences(-1);
  for(let index=0;index<lexical.length;index++){
    if(index===initialSilenceIndex){
      stage0SilenceSet.add(initial.length);stage0Silences.push(initial.length);
      initial.push(prefix);syllableSequence.push(1);quoteWords.push({kind:3,text:' '});
    }
    initial.push(lexical[index]);syllableSequence.push(syllables[index]);quoteWords.push(classified[index]);
    if(lexical[index].hasBreakFlag===1&&!ssmlMarkers.has(index)){
      stage0SilenceSet.add(initial.length);stage0Silences.push(initial.length);
      initial.push(inlineSilence());syllableSequence.push(1);quoteWords.push({kind:3,text:' '});
    }
    appendSsmlSilences(index);
  }
  const options={tableCount:0,sentenceType:Number(classified.at(-1).kind===1&&classified.at(-1).subtype===6),endMode:0};
  const processed=applyNativePunctuationChain(initial,options);
  const beforeQuote=processed.map((word,index)=>({kind:word.kind,pronNonempty:word.hasPron,syllables:syllableSequence[index],state:word.state,level:word.level,marker:word.marker,stateLocked:word.stateLocked,guardB:word.guardB}));
  const groups=buildNativeQuoteRanges(quoteWords,quotePatterns),quoted=applyNativeQuoteChain(beforeQuote,groups,10000);
  const afterEnd=applyNativeSentenceEnd(processed.map((word,index)=>({...word,...quoted[index],pronPointer:word.hasPron,boundary:0,boundaryLocked:0})),0);
  const ended=applyNativeGroupBind(applyNativeBreakFlag(afterEnd));
  let subsequentSilences=null;
  if(silenceConfig!==null){
    // 原第3次0fb704在句尾定级后按2052.INI配置为非零时长词追加kind=3静音词；紧邻已有kind=3静音词时不重复插入。
    const silenceWords=ended.map((word,index)=>({
      id:index,owner:-1,kind:word.kind,state:word.state,level:word.level,duration:word.duration??0,linked:0,
      skip:word.skip,pronPointer:word.pronPointer,language:2052,marker:word.marker,text:quoteWords[index].text,
      input:{explicitDuration:word.explicitDuration??0,overrideFlag:0,hasAttribute:word.explicitDuration!==undefined,parent:word.explicitDuration!==undefined?'self':'none',pronNonempty:Boolean(word.hasPron),special:word.kind===3}
    }));
    const events=buildNativeSilenceEvents(silenceWords,silenceConfig),afterSilence=applyNativeSilenceFull(silenceWords,events);
    subsequentSilences=Object.freeze(afterSilence.map((word,index)=>word.id<0?Object.freeze({index,owner:word.owner,level:word.level,duration:word.duration}):null).filter(Boolean));
  }
  const stripInternal=({hasBreakFlag,...word})=>word;
  return {...(ssmlContext===null?{}:{ssmlSilenceEvents,ssmlAcousticBreaks}),beforeQuote,afterQuote:quoted,groups,initialSilenceIndex,stage0Silences:Object.freeze(stage0Silences),subsequentSilences,words:ended.filter((_,index)=>!stage0SilenceSet.has(index)),initial:initial.map(stripInternal),processed:processed.map(stripInternal),options};
}
