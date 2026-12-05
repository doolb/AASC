/** 受限常用汉字单词的研究性编码器输入；不代表完整前端。 */
import fs from 'node:fs';import path from 'node:path';
import {loadNativeKindRequestPipeline,mapNativeKindPronunciations,collectNativeKindAttributes} from './native_kind_request.mjs';
import {loadNativeLexicon,selectNativePronunciation} from './native_lexicon.mjs';import {loadNativePhoneConverter} from './native_phone_converter.mjs';import {loadNativePhoneMapping} from './native_phone_mapping.mjs';import {parsePhoneTable} from './text_frontend.mjs';import {thirdToneSandhi} from './chinese_tone.mjs';
const invalid=()=>new Error('汉字单词编码器输入无效或未覆盖');
const excluded=/[一不零二三四五六七八九十百千万亿两〇半第]/u;
const toneByPitch=new Map([['HH',1],['LH',2],['LL',3],['HL',4],['MM',5]]),pitchByTone=new Map([[1,'HH'],[2,'LH'],[3,'LL'],[4,'HL'],[5,'MM']]);
export function createNativeHanWordEncoder({pipeline,lexicon,converter,mapping,phoneTable,voice}={}){
  if(!pipeline||typeof pipeline.runRequest!=='function'||!lexicon||typeof lexicon.pronunciations!=='function'||!converter||!Array.isArray(converter.entries)||
    !mapping||typeof mapping.convert!=='function'||!(phoneTable instanceof Map)||typeof voice!=='string'||!voice.length)throw invalid();
  const names=new Map();for(const entry of converter.entries){if(!entry||!Number.isInteger(entry.id)||entry.id<1||entry.id>65535||typeof entry.name!=='string'||names.has(entry.id))throw invalid();names.set(entry.id,entry.name);}
  const id=(name)=>{const value=phoneTable.get(name);if(!Number.isInteger(value)||value<0||value>=192)throw invalid();return value;};
  const boundary=['-bos-','br0','br4','~','-'].map(id);
  return Object.freeze({prepare(text,{speed=0}={}){
    if(typeof text!=='string'||text.length<2||text.length>8||!/^[\u4e00-\u9fa5]+$/u.test(text)||excluded.test(text)||new Set(text).size!==text.length||speed!==0)throw invalid();
    const results=pipeline.runRequest(text,{voice,speed});if(!Array.isArray(results)||results.length!==1)throw invalid();const result=results[0];
    if(result.source!==text||!Array.isArray(result.words)||result.words.length!==1||!Array.isArray(result.tagged)||result.tagged.length!==1||result.tagged[0].word!==text)throw invalid();
    const attribute=result.words[0].attribute;
    // 白名单实体只接受词链和规范化均确认原文保持不变的情形。
    if(attribute!==null){
      if(attribute!=='WhiteListNER')throw invalid();
      const attributes=collectNativeKindAttributes(result.post);
      if(attributes.length!==1||attributes[0]!==attribute)throw invalid();
    }
    const candidates=lexicon.pronunciations(text),tag=result.tagged[0].tag,initial=result.tagged[0].phones;
    const final=result.pronunciations?.[0],phone=final?.phones??initial;
    if(result.pronunciations!==undefined&&(!Array.isArray(result.pronunciations)||result.pronunciations.length!==1||!final||final.word!==text||final.tag!==tag||final.initialPhones!==initial||typeof final.phones!=='string'))throw invalid();
    // 原请求链已独立生成词性，必须精确选择该属性的发音，不能用首候选绕过多音字。
    if(!Array.isArray(candidates)||!candidates.length||candidates.length>512||!Number.isInteger(tag)||tag<0||tag>65535||typeof initial!=='string'||!initial.length||typeof phone!=='string'||selectNativePronunciation(candidates,tag)!==initial)throw invalid();
    const labels=Array.from({length:phone.length},(_,i)=>names.get(phone.charCodeAt(i)));if(labels.some((label)=>typeof label!=='string'))throw invalid();
    const syllables=[[]];for(const label of labels){if(label==='-')syllables.push([]);else syllables.at(-1).push(label);}
    if(syllables.length!==text.length||syllables.some((part)=>part.length!==3||!/^[A-Z]+$/u.test(part[0])||!part.slice(1).every((label)=>/^[A-Z]+_[HML]$/u.test(label))))throw invalid();
    const tones=syllables.map((part)=>toneByPitch.get(part[1].at(-1)+part[2].at(-1)));if(tones.some((tone)=>!tone))throw invalid();
    const transformed=thirdToneSandhi(tones,[tones.length]),voiceIds=[];
    for(let i=0;i<syllables.length;i++){
      if(i)voiceIds.push(boundary[4]);const pitch=pitchByTone.get(transformed[i]);if(!pitch)throw invalid();
      voiceIds.push(id(syllables[i][0].toLowerCase()));for(let j=1;j<3;j++)voiceIds.push(id(syllables[i][j].replace(/_[HML]$/u,`_${pitch[j-1]}`).toLowerCase()));
    }
    const backend=mapNativeKindPronunciations(result,mapping);if(backend.length!==1||backend[0].index!==0)throw invalid();
    const ids=[boundary[0],boundary[1],...voiceIds,boundary[2],boundary[3]];
    const sourceIds=Array.from({length:phone.length},(_,index)=>phone.charCodeAt(index));
    return Object.freeze({ids:Object.freeze(ids),speedRatios:Object.freeze(ids.map(()=>1)),sourceIds:Object.freeze(sourceIds),backendIds:Object.freeze([...backend[0].ids]),attribute});
  }});
}
export function loadNativeHanWordEncoder(directory,{voice}={}){
  const pipeline=loadNativeKindRequestPipeline(directory,{additionalMappingsAbsent:true,otherRecognizersInactive:true,normalizerAttributesAbsent:true});
  const lexicon=loadNativeLexicon(directory,'ZhCN'),converter=loadNativePhoneConverter(directory,'ZhCN'),mapping=loadNativePhoneMapping(directory);
  if(!lexicon||!converter||!mapping)throw invalid();return createNativeHanWordEncoder({pipeline,lexicon,converter,mapping,phoneTable:parsePhoneTable(fs.readFileSync(path.join(directory,'phones.txt'),'utf8')),voice});
}
