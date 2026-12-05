/** 受限英文普通短句的声学输入研究；不承担整句韵律或服务。 */
import fs from 'node:fs';import path from 'node:path';
import {nativeEnglishToPhones} from './english_frontend.mjs';
import {loadNativeKindRequestPipeline} from './native_kind_request.mjs';
import {loadNativeCrossWordPronouncer} from './native_cross_word_pronunciation.mjs';
import {loadNativePhoneConverter} from './native_phone_converter.mjs';
import {parsePhoneTable} from './text_frontend.mjs';
const invalid=()=>new Error('英文普通短句编码器输入无效或未覆盖');
const VOICE='Microsoft Xiaoxiao (Natural) - Chinese (Simplified, China)';

export function createNativeEnglishPhraseEncoder({classify,pronouncer,converter,phoneTable}={}){
  if(typeof classify!=='function'||!pronouncer||typeof pronouncer.prepare!=='function'||!converter||!Array.isArray(converter.entries)||!(phoneTable instanceof Map))throw invalid();
  const names=new Map();for(const entry of converter.entries){
    if(!entry||!Number.isInteger(entry.id)||entry.id<1||entry.id>255||typeof entry.name!=='string'||!entry.name||names.has(entry.id))throw invalid();
    names.set(entry.id,entry.name);
  }
  const id=(name)=>{const value=phoneTable.get(name);if(!Number.isInteger(value)||value<0||value>=192)throw invalid();return value;};
  const boundary=['-bos-','br0','br1','br4','~'].map(id);
  return Object.freeze({prepare(text,{voice=VOICE,speed=0}={}){
    if(typeof text!=='string'||text.length>127||voice!==VOICE||speed!==0)throw invalid();
    const plain=/^[A-Za-z]+(?: [A-Za-z]+){1,5}$/u.test(text),punctuation=plain?null:/^([A-Za-z]+)(,?) ([A-Za-z]+)([.!?]?)$/u.exec(text);
    if(!plain&&!punctuation)throw invalid();
    const expected=plain?text.split(' '):[punctuation[1],...(punctuation[2]?[punctuation[2]]:[]),punctuation[3],...(punctuation[4]?[punctuation[4]]:[])],result=classify(text,{voice,speed});
    if(!result||!Array.isArray(result.words)||result.words.length!==expected.length||result.words.some((word,index)=>word.text!==expected[index]||!Number.isInteger(word.tag)||word.tag<0||word.tag>65535))throw invalid();
    const words=[],phones=[];
    for(const word of result.words.filter((item)=>/^[A-Za-z]+$/u.test(item.text))){
      const selected=pronouncer.prepare(word.text,word.tag);
      if(!selected||!Array.isArray(selected.sourceIds)||!selected.sourceIds.length||selected.sourceIds.length>384||!Array.isArray(selected.backendIds)||!selected.backendIds.length||selected.backendIds.length>384||selected.backendIds.some((value)=>!Number.isInteger(value)||value<1||value>65535))throw invalid();
      const labels=selected.sourceIds.map((value)=>{const name=names.get(value);if(!name)throw invalid();return name==='&'?'-':name;});
      let converted;try{converted=nativeEnglishToPhones(labels);}catch{throw invalid();}
      phones.push(converted.map(id));words.push(Object.freeze({text:word.text,tag:word.tag,sourceIds:Object.freeze([...selected.sourceIds]),backendIds:Object.freeze([...selected.backendIds])}));
    }
    const ids=[boundary[0],boundary[1]];for(let index=0;index<phones.length;index++){
      if(index){if(punctuation?.[2])ids.push(id('br3'),id('punc,'),boundary[1]);else ids.push(boundary[2]);}ids.push(...phones[index]);
    }
    ids.push(boundary[3]);if(punctuation?.[4])ids.push(id(`punc${punctuation[4]}`));ids.push(boundary[4]);
    if(ids.length>4096)throw invalid();
    return Object.freeze({ids:Object.freeze(ids),speedRatios:Object.freeze(ids.map(()=>1)),words:Object.freeze(words)});
  }});
}
export function loadNativeEnglishPhraseEncoder(directory){
  const pipeline=loadNativeKindRequestPipeline(directory,{additionalMappingsAbsent:true,otherRecognizersInactive:true,normalizerAttributesAbsent:true});
  const pronouncer=loadNativeCrossWordPronouncer(directory),converter=loadNativePhoneConverter(directory,'EnUS');
  return createNativeEnglishPhraseEncoder({classify:(text,options)=>pipeline.runEnglishSegment(text,options),pronouncer,converter,
    phoneTable:parsePhoneTable(fs.readFileSync(path.join(directory,'phones.txt'),'utf8'))});
}
