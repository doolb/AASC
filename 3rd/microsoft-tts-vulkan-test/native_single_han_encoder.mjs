/** 受限单汉字的研究性编码器输入；不代表完整前端或生产路径。 */
import fs from 'node:fs';import path from 'node:path';
import {loadNativeKindRequestPipeline,mapNativeKindPronunciations} from './native_kind_request.mjs';
import {loadNativeLexicon,selectNativePronunciation} from './native_lexicon.mjs';import {loadNativePhoneConverter} from './native_phone_converter.mjs';import {loadNativePhoneMapping} from './native_phone_mapping.mjs';import {parsePhoneTable} from './text_frontend.mjs';
const invalid=()=>new Error('单汉字编码器输入无效或未覆盖');
const excluded=new Set([...'一不零二三四五六七八九十百千万亿两〇半第']);
export function createNativeSingleHanEncoder({pipeline,lexicon,converter,mapping,phoneTable,voice}={}){
  if(!pipeline||typeof pipeline.runRequest!=='function'||!lexicon||typeof lexicon.pronunciations!=='function'||
    !converter||!Array.isArray(converter.entries)||!mapping||typeof mapping.convert!=='function'||!(phoneTable instanceof Map)||typeof voice!=='string'||!voice.length)throw invalid();
  const names=new Map();for(const entry of converter.entries){
    if(!entry||!Number.isInteger(entry.id)||entry.id<1||entry.id>65535||typeof entry.name!=='string'||names.has(entry.id))throw invalid();names.set(entry.id,entry.name);
  }
  const id=(name)=>{const value=phoneTable.get(name);if(!Number.isInteger(value)||value<0||value>=192)throw invalid();return value;};
  const boundary=['-bos-','br0','br4','~'].map(id);
  return Object.freeze({prepare(text,{speed=0}={}){
    if(typeof text!=='string'||text.length!==1||text.charCodeAt(0)<0x4e00||text.charCodeAt(0)>0x9fa5||excluded.has(text)||speed!==0)throw invalid();
    const results=pipeline.runRequest(text,{voice,speed});if(!Array.isArray(results)||results.length!==1)throw invalid();const result=results[0];
    if(result.source!==text||!Array.isArray(result.words)||result.words.length!==1||result.words[0].attribute!==null||
      !Array.isArray(result.tagged)||result.tagged.length!==1||result.tagged[0].word!==text)throw invalid();
    const candidates=lexicon.pronunciations(text),tag=result.tagged[0].tag,initial=result.tagged[0].phones;
    const final=result.pronunciations?.[0],phone=final?.phones??initial;
    if(result.pronunciations!==undefined&&(!Array.isArray(result.pronunciations)||result.pronunciations.length!==1||!final||final.word!==text||final.tag!==tag||final.initialPhones!==initial||typeof final.phones!=='string'))throw invalid();
    if(!Array.isArray(candidates)||!candidates.length||candidates.length>512||!Number.isInteger(tag)||tag<0||tag>65535||typeof initial!=='string'||!initial.length||typeof phone!=='string'||phone.length!==3||selectNativePronunciation(candidates,tag)!==initial)throw invalid();
    const labels=Array.from({length:phone.length},(_,i)=>names.get(phone.charCodeAt(i)));
    if(!labels.every((label)=>typeof label==='string')||!/^[A-Z]+$/u.test(labels[0])||!labels.slice(1).every((label)=>/^[A-Z]+_[HML]$/u.test(label)))throw invalid();
    const backend=mapNativeKindPronunciations(result,mapping);if(backend.length!==1||backend[0].index!==0)throw invalid();
    const ids=[boundary[0],boundary[1],...labels.map((label)=>id(label.toLowerCase())),boundary[2],boundary[3]];
    const sourceIds=Array.from({length:phone.length},(_,index)=>phone.charCodeAt(index));
    return Object.freeze({ids:Object.freeze(ids),speedRatios:Object.freeze(ids.map(()=>1)),sourceIds:Object.freeze(sourceIds),backendIds:Object.freeze([...backend[0].ids])});
  }});
}
export function loadNativeSingleHanEncoder(directory,{voice}={}){
  const pipeline=loadNativeKindRequestPipeline(directory,{additionalMappingsAbsent:true,otherRecognizersInactive:true,normalizerAttributesAbsent:true});
  const lexicon=loadNativeLexicon(directory,'ZhCN'),converter=loadNativePhoneConverter(directory,'ZhCN'),mapping=loadNativePhoneMapping(directory);
  if(!lexicon||!converter||!mapping)throw invalid();const phoneTable=parsePhoneTable(fs.readFileSync(path.join(directory,'phones.txt'),'utf8'));
  return createNativeSingleHanEncoder({pipeline,lexicon,converter,mapping,phoneTable,voice});
}
