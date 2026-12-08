import {loadNativeSsmlSpellout} from './native_ssml_context.mjs';
import{loadNativeAcousticPhones}from'./native_acoustic_phones.mjs';
import{loadNativeQuotePatterns}from'./native_quote_ranges.mjs';
import{loadNativeAcousticPunctuation}from'./native_acoustic_punctuation.mjs';
import{loadNativeSilenceConfig}from'./native_silence_config.mjs';
/** 有界混语单段研究编码器；独立生成全链上下文，不加载DLL或参考数据。 */
import{loadNativeKindRequestPipeline}from'./native_kind_request.mjs';
import{loadNativePhoneConverter}from'./native_phone_converter.mjs';import{loadNativePhoneMapping}from'./native_phone_mapping.mjs';
import{createNativeHanPhoneCodec}from'./native_han_phone_codec.mjs';
import{projectNativeDefaultProsody}from'./native_default_prosody.mjs';import{projectNativeNormalizedOrigins}from'./native_normalized_origins.mjs';
import{prepareNativeInputText}from'./native_input_prepare.mjs';
const invalid=()=>new Error('混语上下文编码器输入无效或未覆盖');
export function createNativeMixedContextEncoder({pipeline,converter,mapping,english=null,punctuation=null,quotePatterns=[],silenceConfig=null,phoneTable,voice,spellout=null}={}){
 if(!pipeline||typeof pipeline.runMixedSegment!=='function'||!mapping||typeof mapping.convert!=='function'||english!==null&&typeof english.prepare!=='function'||!(phoneTable instanceof Map)||typeof voice!=='string'||!voice)throw invalid();
 const codec=createNativeHanPhoneCodec({converter,phoneTable}),id=name=>{const code=phoneTable.get(name);if(!Number.isInteger(code)||code<0||code>=192)throw invalid();return code;};
 const [bos,start,finalBreak,stop,delimiter]=['-bos-','br0','br4','~','-'].map(id);
 return Object.freeze({prepare(text,{speed=0,sourceBase,ssmlContext=null}={}){
  if(typeof text!=='string'||!text.length||text.length>500||speed!==0)throw invalid();
  const result=pipeline.runMixedSegment(text,{voice,speed,sourceBase,withPronunciations:true,ssmlContext}),origins=projectNativeNormalizedOrigins(result.post,{sourceTags:result.rawTagged?.map(token=>token.tag)??null}),classified=result.classification?.words;
  if(result.source!==prepareNativeInputText(text,{additionalMappingsAbsent:true})||!Array.isArray(result.words)||result.words.length!==origins.length||JSON.stringify(origins)!==JSON.stringify(result.origins)||!Array.isArray(classified)||classified.length!==origins.length||!Array.isArray(result.pronunciations)||result.pronunciations.length!==origins.length)throw invalid();
  const parts=result.words.map((word,index)=>{
   if(word.text!==origins[index].text||word.tag!==classified[index].tag||word.text!==classified[index].text)throw invalid();
   const initial=result.tagged[index],pronunciation=result.pronunciations[index];
   if(ssmlContext?.nodes.some(node=>node.kind===4&&origins[index].start>=node.start&&origins[index].start<node.start+node.length)){
    if(typeof spellout!=='function')throw invalid();return spellout(word.text);
   }
   if(!initial||initial.word!==word.text||initial.tag!==word.tag||!pronunciation||pronunciation.word!==word.text||pronunciation.tag!==word.tag||pronunciation.initialPhones!==initial.phones)throw invalid();
   if(classified[index].kind===1||pronunciation.phones===null&&(/^[\p{P}\p{S}]+$/u.test(word.text)||[13,14].includes(pronunciation.source))){
    if(classified[index].kind===1&&(initial.phones!==null||pronunciation.phones!==null))throw invalid();
    if(classified[index].kind!==1&&pronunciation.phones!==null)throw invalid();
    return null;
   }
   if(classified[index].kind!==0)throw invalid();
   if(word.english===true){
    if(pronunciation.phones!==initial.phones)throw invalid();
    const encoded=result.englishEncodings?.[index]??english?.prepare(word.text,{speed,tag:word.tag}),values=encoded?.ids,ratios=encoded?.speedRatios,backend=encoded?.backendIds;
    if(!Array.isArray(values)||values.length<5||values.length>4096||values[0]!==bos||values[1]!==start||values.at(-2)!==finalBreak||values.at(-1)!==stop||values.some(value=>!Number.isInteger(value)||value<0||value>=192)||!Array.isArray(ratios)||ratios.length!==values.length||ratios.some(value=>value!==1)||!Array.isArray(backend)||!backend.length||backend.length>384||backend.some(value=>!Number.isInteger(value)||value<1||value>65535))throw invalid();
    if(result.englishContextSources&&initial.phones!==(result.englishContextSources[index]?String.fromCharCode(...result.englishContextSources[index]):null))throw invalid();
    const phones=values.slice(2,-2);return {english:true,ids:phones,syllableCount:1+phones.filter(value=>value===delimiter).length,backendIds:[...backend],tones:[]};
   }
   const isHan=/^\p{Script=Han}+$/u.test(word.text);
   const primaryNonHan=!isHan&&pronunciation.phones!==null&&(word.primaryLatin===true&&/^[A-Za-z]+$/u.test(word.text)||/^[\p{N}\p{P}\p{S}]+$/u.test(word.text));
   if(!isHan&&!primaryNonHan)throw invalid();
   const part=codec.parse(pronunciation.phones,isHan?Array.from(word.text).length:null),backend=mapping.convert(part.sourceIds);
   if(!backend||backend.status!==0||backend.truncated||!Array.isArray(backend.ids)||!backend.ids.length)throw invalid();
   return {...part,english:false,primaryLatin:primaryNonHan,syllableCount:part.syllables.length,backendIds:[...backend.ids]};
  });
  const prosodyInput=classified.map((word,index)=>{
   const extra={};
   if(origins[index].inlineBreakMs>0)extra.inlineBreakMs=origins[index].inlineBreakMs;
   if(parts[index]===null&&word.kind===0&&[13,14].includes(result.pronunciations[index].source))extra.fcsSilent=true;
   return Object.keys(extra).length?{...word,...extra}:word;
  });
  const prosody=projectNativeDefaultProsody(prosodyInput,parts.map(part=>part?.syllableCount??0),{normalizedOrigins:true,quotePatterns,silenceConfig,ssmlContext:ssmlContext===null?null:{...ssmlContext,starts:origins.map(word=>word.start)}}),ids=[bos,start],toneGroups=[],words=[],wordBoundaries=new Map();
  for(let index=0;index<parts.length;index++){
   const part=parts[index],word=result.words[index];
   if(!part){
    if(punctuation){
     const group=punctuation.consume(classified,index);index=group.end;
     if(words.length&&group.output){const mapped=phoneTable.get(group.output);if(mapped!==undefined){if(!Number.isInteger(mapped)||mapped<0||mapped>=192)throw invalid();ids.push(mapped);}if(index+1<parts.length||ssmlContext?.followingBoundary)ids.push(start);}
    }else{
     if(!/^[,.!?;:、。]$/u.test(word.text))throw invalid();
     if(word.text!==':')ids.push(id(`punc${word.text}`));if(parts.slice(index+1).some(Boolean))ids.push(start);
    }
    continue;
   }
   let beforeChars='',afterChars='';
   if(!part.english&&!part.primaryLatin){
    for(let p=index-1;p>=0&&beforeChars.length<2;p--){
     const prev=parts[p];if(!prev||prev.english||prev.primaryLatin)break;
     beforeChars=result.words[p].text+beforeChars;
    }
    for(let n=index+1;n<parts.length&&afterChars.length<2;n++){
     const next=parts[n];if(!next||next.english||next.primaryLatin)break;
     afterChars+=result.words[n].text;
    }
   }
   const rendered=part.english?part:(part.primaryLatin?codec.encodePrimary:codec.encode)(word.text,part,parts[index+1]?.tones[0]??0,false,{beforeChars,afterChars,scope:word.attribute||''});
   if(!part.english)toneGroups.push(rendered.toneGroup);
   const state=prosody.words[index].state;if(![1,2,3,4,5,6].includes(state)||ssmlContext===null&&![2,3,4,5].includes(state))throw invalid();
   const ssmlBreak=prosody.ssmlAcousticBreaks?.get(index);
   ids.push(...rendered.ids,id(`br${ssmlBreak??Math.max(1,Math.min(4,state-1))}`));
   wordBoundaries.set(index,ids.length-1);
   words.push({text:word.text,english:part.english,backendIds:[...part.backendIds],tones:[...rendered.tones]});
  }
  ids.push(stop);if(ids.length>4096)throw invalid();
  // 显式 break 归属前一个可读词；句首使用 br0。时长优先复用 0fb704 的显式时长结果。
  const silences=(ssmlContext?.nodes??[]).flatMap((node,nodeIndex)=>{
   if(node.kind!==1)return [];
   const event=prosody.ssmlSilenceEvents.find(item=>item.nodeIndex===nodeIndex);
   // -7 是未指定 strength/time 的原始标记，保留原 level=0 的配置时长；
   // 六种显式 strength 的音频层时长为 0、250、500、750、1000、1250ms。
   const strength=node.explicitBreak.strength;
   const durationMs=event?.result??(strength===-7?(silenceConfig?.values[0]??0):(-strength-1)*250);
   let phoneIndex=1;
   for(const [index,boundary] of wordBoundaries){if(origins[index].start<node.start)phoneIndex=boundary;}
   return [{phoneIndex,durationMs}];
  });
  return Object.freeze({ids:Object.freeze(ids),speedRatios:Object.freeze(ids.map(()=>1)),words:Object.freeze(words),toneGroups:Object.freeze(toneGroups),fcsAttributes:Object.freeze(result.fcsPronunciations.flatMap(word=>word.attributes.map(attribute=>({text:word.word,...attribute})))),...(ssmlContext===null?{}:{ssmlSilenceEvents:prosody.ssmlSilenceEvents,silences:Object.freeze(silences.map(Object.freeze))}),initialSilenceIndex:prosody.initialSilenceIndex,stage0Silences:prosody.stage0Silences,silenceConfig,subsequentSilences:prosody.subsequentSilences,initialSilenceInput:result.words.map((word,index)=>({kind:classified[index].kind,skip:0,pronPointer:Number(parts[index]!==null),language:2052,text:word.text})),prosodyBeforeQuote:prosody.beforeQuote,prosodyAfterQuote:prosody.afterQuote,prosodyQuoteRanges:prosody.groups,punctuationEntry:prosody.initial,punctuationAfter:prosody.processed,punctuationOptions:prosody.options});
 }});
}
export function loadNativeMixedContextEncoder(directory,{voice='Microsoft Xiaoxiao (Natural) - Chinese (Simplified, China)'}={}){
 const phoneTable=loadNativeAcousticPhones(directory).table;let spellout=null;
 return createNativeMixedContextEncoder({spellout:text=>(spellout??=loadNativeSsmlSpellout(directory,phoneTable))(text),punctuation:loadNativeAcousticPunctuation(directory),quotePatterns:loadNativeQuotePatterns(directory),silenceConfig:loadNativeSilenceConfig(directory),pipeline:loadNativeKindRequestPipeline(directory,{additionalMappingsAbsent:true,otherRecognizersInactive:true,normalizerAttributesAbsent:true}),converter:loadNativePhoneConverter(directory,'ZhCN'),mapping:loadNativePhoneMapping(directory),phoneTable,voice});
}
