/** 普通汉字句链的研究声学准备；复用句内最终发音，不调用Wine或逐词重跑前端。 */
import fs from 'node:fs';import path from 'node:path';
import {loadNativeKindRequestPipeline,mapNativeKindPronunciations,collectNativeKindAttributes} from './native_kind_request.mjs';
import {loadNativeLexicon,selectNativePronunciation} from './native_lexicon.mjs';import {loadNativePhoneConverter} from './native_phone_converter.mjs';import {loadNativePhoneMapping} from './native_phone_mapping.mjs';
import {thirdToneSandhi,yiBuToneSandhi} from './chinese_tone.mjs';import {parsePhoneTable} from './text_frontend.mjs';
import {projectNativeDefaultProsody}from'./native_default_prosody.mjs';
import {prepareNativeInputText}from'./native_input_prepare.mjs';
import{projectNativeNormalizedOrigins,isNativeNormalizedHanAttribute}from'./native_normalized_origins.mjs';
import {isNativeHanContextText}from'./native_han_request_text.mjs';
const invalid=()=>new Error('上下文汉字编码器输入无效或未覆盖');
const toneByPitch=new Map([['HH',1],['LH',2],['LL',3],['HL',4],['MM',5]]),pitchByTone=new Map([[1,'HH'],[2,'LH'],[3,'LL'],[4,'HL'],[5,'MM']]);
export function createNativeHanContextEncoder({pipeline,lexicon,converter,mapping,phoneTable,voice}={}){
  if(!pipeline||typeof pipeline.runRequest!=='function'||!lexicon||typeof lexicon.pronunciations!=='function'||!converter||!Array.isArray(converter.entries)||!mapping||typeof mapping.convert!=='function'||!(phoneTable instanceof Map)||typeof voice!=='string'||!voice.length)throw invalid();
  const names=new Map();for(const entry of converter.entries){if(!entry||!Number.isInteger(entry.id)||entry.id<1||entry.id>65535||typeof entry.name!=='string'||names.has(entry.id))throw invalid();names.set(entry.id,entry.name);}
  const id=name=>{const code=phoneTable.get(name);if(!Number.isInteger(code)||code<0||code>=192)throw invalid();return code;};
  const [bos,start,stop,delimiter]=['-bos-','br0','~','-'].map(id);
  const parse=(phone,length)=>{
    if(typeof phone!=='string'||!phone.length||phone.length>384)throw invalid();
    const sourceIds=Array.from({length:phone.length},(_,index)=>phone.charCodeAt(index)),syllables=[[]];
    for(const code of sourceIds){const name=names.get(code);if(typeof name!=='string')throw invalid();if(name==='-')syllables.push([]);else syllables.at(-1).push(name);}
    if(syllables.length!==length||syllables.some(part=>part.length!==3||!/^[A-Z]+$/u.test(part[0])||part.slice(1).some(name=>!/^[A-Z]+_[HML]$/u.test(name))))throw invalid();
    const tones=syllables.map(part=>toneByPitch.get(part[1].at(-1)+part[2].at(-1)));if(tones.some(tone=>tone===undefined))throw invalid();
    return {sourceIds,syllables,tones};
  };
  const prepare=(text,{speed=0}={},normalized=false)=>{
    if((normalized?typeof text!=='string'||!text.length||text.length>127:!isNativeHanContextText(text))||speed!==0)throw invalid();
    const results=normalized?[pipeline.runNormalizedSegment(text,{voice,speed,withPronunciations:true})]:pipeline.runRequest(text,{voice,speed});if(!Array.isArray(results)||results.length!==1)throw invalid();const result=results[0];
    if(!result||result.source!==prepareNativeInputText(text,{additionalMappingsAbsent:true})||!Array.isArray(result.words)||!result.words.length||result.words.length>127||!Array.isArray(result.tagged)||!Array.isArray(result.pronunciations)||result.tagged.length!==result.words.length||result.pronunciations.length!==result.words.length||!normalized&&result.words.map(word=>word.text).join('')!==result.source)throw invalid();
    const classified=result.classification?.words;if(!Array.isArray(classified)||classified.length!==result.words.length||classified.some((word,index)=>word.text!==result.words[index].text||word.tag!==result.words[index].tag))throw invalid();
    const origins=normalized?projectNativeNormalizedOrigins(result.post):null;
    if(normalized&&JSON.stringify(origins)!==JSON.stringify(result.origins))throw invalid();
    const attributes=origins?origins.map(word=>word.attribute):collectNativeKindAttributes(result.post);if(attributes.length!==result.words.length)throw invalid();
    const parsed=result.words.map((word,index)=>{
      const initial=result.tagged[index],final=result.pronunciations[index];
      if(!word||word.language!==2052||word.kind!==0||word.normalSkip!==0||word.sourceSpanNodes!==0||word.scope||(![null,'WhiteListNER'].includes(word.attribute)&&!(normalized&&word.normalizedOrigin===true&&isNativeNormalizedHanAttribute(word.attribute)))||word.attribute!==attributes[index]||!initial||initial.word!==word.text||initial.tag!==word.tag||!Number.isInteger(initial.tag)||initial.phones!==null&&(typeof initial.phones!=='string'||!initial.phones.length)||!final||final.word!==word.text||final.tag!==initial.tag||final.initialPhones!==initial.phones)throw invalid();
      if(classified[index].kind===1||word.text==='.'){
        if(!/^[,.!?;:、。]$/u.test(word.text)||initial.phones!==null||final.phones!==null)throw invalid();return null;
      }
      if(classified[index].kind!==0||!/^[\u4e00-\u9fa5]+$/u.test(word.text))throw invalid();
      const candidates=lexicon.pronunciations(word.text);if(!Array.isArray(candidates)||candidates.length>512||selectNativePronunciation(candidates,initial.tag)!==initial.phones)throw invalid();
      if(initial.phones===null){const resolved=result.lexicalPronunciations?.[index];if(!resolved||resolved.word!==word.text||resolved.tag!==initial.tag||resolved.initialPhones!==null||resolved.source!==16||resolved.fallback?.status!==0||resolved.fallback.complete!==true||String.fromCharCode(...resolved.fallback.ids)!==resolved.phones||final.fallback!==resolved.fallback)throw invalid();}
      return parse(final.phones,word.text.length);
    });
    const mapped=mapNativeKindPronunciations(result,mapping),spoken=parsed.flatMap((word,index)=>word?[index]:[]);
    if(mapped.length!==spoken.length||mapped.some((word,index)=>word.index!==spoken[index]))throw invalid();
    const backends=new Map(mapped.map(word=>[word.index,word.ids])),prosody=projectNativeDefaultProsody(classified,parsed.map(part=>part?.syllables.length??0),{normalizedOrigins:normalized});
    const ids=[bos,start],toneGroups=[],words=[];
    for(let index=0;index<parsed.length;index++){
      const part=parsed[index],word=result.words[index],state=prosody.words[index];
      if(!part){
        if(word.text!==':')ids.push(id(`punc${word.text}`));if(parsed.slice(index+1).some(Boolean))ids.push(start);continue;
      }
      const third=thirdToneSandhi(part.tones,[part.tones.length]);
      toneGroups.push({lengths:[part.tones.length],before:[...part.tones],after:[...third],status:0});
      const following=word.text==='一'?(parsed[index+1]?.tones[0]??0):0;
      const tones=yiBuToneSandhi([{text:word.text,type:0,language:2052,scope:''}],third,following);
      for(let syllable=0;syllable<part.syllables.length;syllable++){
        if(syllable)ids.push(delimiter);const labels=part.syllables[syllable],pitch=pitchByTone.get(tones[syllable]);if(!pitch)throw invalid();
        ids.push(id(labels[0].toLowerCase()));for(let position=1;position<3;position++)ids.push(id(labels[position].replace(/_[HML]$/u,`_${pitch[position-1]}`).toLowerCase()));
      }
      if(![2,3,4,5].includes(state.state))throw invalid();ids.push(id(`br${state.state-1}`));
      words.push({text:word.text,sourceIds:[...part.sourceIds],backendIds:[...backends.get(index)],tones});
    }
    ids.push(stop);if(ids.length>4096)throw invalid();
    return Object.freeze({ids:Object.freeze(ids),speedRatios:Object.freeze(ids.map(()=>1)),words:Object.freeze(words),toneGroups:Object.freeze(toneGroups),prosodyBeforeQuote:prosody.beforeQuote,punctuationEntry:prosody.initial,punctuationAfter:prosody.processed,punctuationOptions:prosody.options});
  };
  return Object.freeze({prepare:(text,options)=>prepare(text,options),prepareNormalized:(text,options)=>prepare(text,options,true)});
}
export function loadNativeHanContextEncoder(directory,{voice='Microsoft Xiaoxiao (Natural) - Chinese (Simplified, China)'}={}){
  const pipeline=loadNativeKindRequestPipeline(directory,{additionalMappingsAbsent:true,otherRecognizersInactive:true,normalizerAttributesAbsent:true}),lexicon=loadNativeLexicon(directory,'ZhCN'),converter=loadNativePhoneConverter(directory,'ZhCN'),mapping=loadNativePhoneMapping(directory);
  if(!lexicon||!converter||!mapping)throw invalid();return createNativeHanContextEncoder({pipeline,lexicon,converter,mapping,voice,phoneTable:parsePhoneTable(fs.readFileSync(path.join(directory,'phones.txt'),'utf8'))});
}
