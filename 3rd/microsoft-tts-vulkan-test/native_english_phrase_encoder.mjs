/** 普通英文单句的独立分类、上下文发音及默认韵律；结构化输入仍需独立验证。 */
import fs from 'node:fs';import path from 'node:path';
import {projectNativeDefaultProsody}from'./native_default_prosody.mjs';
import {isNativeEnglishPhraseText}from'./native_english_request_text.mjs';
import {nativeEnglishToPhones} from './english_frontend.mjs';
import {loadNativeKindRequestPipeline} from './native_kind_request.mjs';
import {loadNativeCrossWordPronouncer} from './native_cross_word_pronunciation.mjs';
import {loadNativeEnglishWordEncoder} from './native_english_word_encoder.mjs';
import {loadNativeLexicon} from './native_lexicon.mjs';
import {loadNativeMixlingualLexicon} from './native_mixlingual_lexicon.mjs';
import {loadNativePhoneConverter} from './native_phone_converter.mjs';
import {parsePhoneTable} from './text_frontend.mjs';
const invalid=()=>new Error('英文短句编码器输入无效或未覆盖');
const VOICE='Microsoft Xiaoxiao (Natural) - Chinese (Simplified, China)';

export function createNativeEnglishPhraseEncoder({classify,pronouncer,converter,phoneTable,specialKind=null,specialEncoder=null}={}){
  if(typeof classify!=='function'||!pronouncer||typeof pronouncer.prepare!=='function'||!converter||!Array.isArray(converter.entries)||!(phoneTable instanceof Map)||
    (specialKind===null)!==(specialEncoder===null)||specialKind!==null&&(typeof specialKind!=='function'||typeof specialEncoder.prepare!=='function'))throw invalid();
  const names=new Map();for(const entry of converter.entries){
    if(!entry||!Number.isInteger(entry.id)||entry.id<1||entry.id>255||typeof entry.name!=='string'||!entry.name||names.has(entry.id))throw invalid();
    names.set(entry.id,entry.name);
  }
  const id=(name)=>{const value=phoneTable.get(name);if(!Number.isInteger(value)||value<0||value>=192)throw invalid();return value;};
  const boundary=['-bos-','br0','br1','br4','~'].map(id);
  return Object.freeze({prepare(text,{voice=VOICE,speed=0,sourceBase}={}){
    if(!isNativeEnglishPhraseText(text)||voice!==VOICE||speed!==0)throw invalid();
    const expected=text.match(/[A-Za-z]+|[,.!?]/gu),result=classify(text,{voice,speed,sourceBase});
    if(!result||!Array.isArray(result.words)||result.words.length!==expected.length||result.words.some((word,index)=>word.text!==expected[index]||!Number.isInteger(word.tag)||word.tag<0||word.tag>65535))throw invalid();
    const classified=result.classification?.words;
    if(!Array.isArray(classified)||classified.length!==expected.length||classified.some((word,index)=>word.text!==expected[index]||word.tag!==result.words[index].tag))throw invalid();
    const words=[],phones=[];
    for(const word of result.words.filter((item)=>/^[A-Za-z]+$/u.test(item.text))){
      const kind=specialKind?specialKind(word.text):null;if(![null,'mixed','spellout','fallback'].includes(kind))throw invalid();
      if(kind!==null){
        // 单词研究入口只在已识别的特殊分支使用；失败不能回退普通词候选。
        const selected=specialEncoder.prepare(word.text,{speed}),values=selected?.ids,ratios=selected?.speedRatios,backend=selected?.backendIds;
        if(!Array.isArray(values)||values.length<5||values.length>4096||values[0]!==boundary[0]||values[1]!==boundary[1]||values.at(-2)!==boundary[3]||values.at(-1)!==boundary[4]||values.some((value)=>!Number.isInteger(value)||value<0||value>=192)||
          !Array.isArray(ratios)||ratios.length!==values.length||ratios.some((value)=>value!==1)||!Array.isArray(backend)||!backend.length||backend.length>384||backend.some((value)=>!Number.isInteger(value)||value<1||value>65535))throw invalid();
        const source=selected.sourceIds;if(source!==undefined&&(!Array.isArray(source)||!source.length||source.length>384||source.some((value)=>!Number.isInteger(value)||value<1||value>255)))throw invalid();
        phones.push(values.slice(2,-2));words.push(Object.freeze({text:word.text,tag:word.tag,kind,sourceIds:source===undefined?null:Object.freeze([...source]),backendIds:Object.freeze([...backend])}));continue;
      }
      const selected=pronouncer.prepare(word.text,word.tag);
      if(!selected||!Array.isArray(selected.sourceIds)||!selected.sourceIds.length||selected.sourceIds.length>384||!Array.isArray(selected.backendIds)||!selected.backendIds.length||selected.backendIds.length>384||selected.backendIds.some((value)=>!Number.isInteger(value)||value<1||value>65535))throw invalid();
      const labels=selected.sourceIds.map((value)=>{const name=names.get(value);if(!name)throw invalid();return name==='&'?'-':name;});
      let converted;try{converted=nativeEnglishToPhones(labels);}catch{throw invalid();}
      phones.push(converted.map(id));words.push(Object.freeze({text:word.text,tag:word.tag,kind:'ordinary',sourceIds:Object.freeze([...selected.sourceIds]),backendIds:Object.freeze([...selected.backendIds])}));
    }
    let spokenIndex=0;
    const syllables=expected.map((word)=>/^[A-Za-z]+$/u.test(word)?1+phones[spokenIndex++].filter(value=>value===id('-')).length:0);
    const prosody=projectNativeDefaultProsody(classified,syllables),ids=[boundary[0],boundary[1]];
    spokenIndex=0;
    for(let index=0;index<expected.length;index++){
      if(syllables[index]){
        const state=prosody.words[index].state;if(![2,3,4,5].includes(state))throw invalid();
        ids.push(...phones[spokenIndex++],id(`br${state-1}`));continue;
      }
      ids.push(id(`punc${expected[index]}`));if(syllables.slice(index+1).some(Boolean))ids.push(boundary[1]);
    }
    ids.push(boundary[4]);if(ids.length>4096)throw invalid();
    return Object.freeze({ids:Object.freeze(ids),speedRatios:Object.freeze(ids.map(()=>1)),words:Object.freeze(words),prosodyBeforeQuote:prosody.beforeQuote,punctuationEntry:prosody.initial,punctuationAfter:prosody.processed,punctuationOptions:prosody.options});
  }});
}
export function loadNativeEnglishPhraseEncoder(directory){
  const pipeline=loadNativeKindRequestPipeline(directory,{additionalMappingsAbsent:true,otherRecognizersInactive:true,normalizerAttributesAbsent:true});
  const pronouncer=loadNativeCrossWordPronouncer(directory),converter=loadNativePhoneConverter(directory,'EnUS');
  const lexicon=loadNativeLexicon(directory,'EnUS'),mixlingual=loadNativeMixlingualLexicon(directory),specialEncoder=loadNativeEnglishWordEncoder(directory);
  if(!lexicon||!mixlingual||!specialEncoder)throw invalid();
  const specialKind=(word)=>{
    if(mixlingual.lookup(word)!==null)return 'mixed';
    if(/^[A-Za-z]$/u.test(word)||/^[A-Z]{2}$/u.test(word))return 'spellout';
    if(lexicon.pronunciations(word).length===0)return /^[A-Z]{3,4}$/u.test(word)?'spellout':'fallback';
    return null;
  };
  return createNativeEnglishPhraseEncoder({classify:(text,options)=>pipeline.runEnglishSegment(text,options),pronouncer,converter,
    phoneTable:parsePhoneTable(fs.readFileSync(path.join(directory,'phones.txt'),'utf8')),specialKind,specialEncoder});
}
