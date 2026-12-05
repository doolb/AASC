/** 受限中文双词的独立声学输入研究；不承担完整变调或服务。 */
import fs from 'node:fs';import path from 'node:path';
import {loadNativeKindRequestPipeline,mapNativeKindPronunciations} from './native_kind_request.mjs';
import {loadNativeSingleHanEncoder} from './native_single_han_encoder.mjs';import {loadNativeHanWordEncoder} from './native_han_word_encoder.mjs';
import {loadNativePhoneConverter} from './native_phone_converter.mjs';import {loadNativePhoneMapping} from './native_phone_mapping.mjs';import {parsePhoneTable} from './text_frontend.mjs';
const invalid=()=>new Error('中文双词编码器输入无效或未覆盖');
const VOICE='Microsoft Xiaoxiao (Natural) - Chinese (Simplified, China)';

export function createNativeTwoHanWordsEncoder({pipeline,single,multi,mapPronunciations,converter,phoneTable}={}){
  if(!pipeline||typeof pipeline.runRequest!=='function'||!single||typeof single.prepare!=='function'||!multi||typeof multi.prepare!=='function'||typeof mapPronunciations!=='function'||!converter||!Array.isArray(converter.entries)||!(phoneTable instanceof Map))throw invalid();
  const names=new Map();for(const entry of converter.entries){
    if(!entry||!Number.isInteger(entry.id)||entry.id<1||entry.id>65535||typeof entry.name!=='string'||!entry.name||names.has(entry.id))throw invalid();names.set(entry.id,entry.name);
  }
  const id=(name)=>{const value=phoneTable.get(name);if(!Number.isInteger(value)||value<0||value>=192)throw invalid();return value;};
  const boundary=['-bos-','br0','br1','br4','~'].map(id);
  return Object.freeze({prepare(text,{speed=0}={}){
    if(typeof text!=='string'||text.length<2||text.length>32||!/^[\u4e00-\u9fa5]+$/u.test(text)||speed!==0)throw invalid();
    const results=pipeline.runRequest(text,{voice:VOICE,speed});
    if(!Array.isArray(results)||results.length!==1)throw invalid();const result=results[0];
    if(!result||result.source!==text||!Array.isArray(result.words)||result.words.length!==2||!Array.isArray(result.tagged)||result.tagged.length!==2||
      result.words.map((word)=>word.text).join('')!==text||result.words.some((word,index)=>![null,'WhiteListNER'].includes(word.attribute)||word.attribute!==null&&word.text.length<2||result.tagged[index]?.word!==word.text||typeof result.tagged[index].phones!=='string'))throw invalid();
    const mapped=mapPronunciations(result);if(!Array.isArray(mapped)||mapped.length!==2||mapped.some((item,index)=>item?.index!==index||!Array.isArray(item.ids)))throw invalid();
    const parts=result.words.map((word)=>word.text.length===1?single.prepare(word.text,{speed}):multi.prepare(word.text,{speed}));
    for(let index=0;index<parts.length;index++){
      const part=parts[index],phone=result.pronunciations?.[index]?.phones??result.tagged[index].phones;
      if(typeof phone!=='string')throw invalid();const source=Array.from({length:phone.length},(_,at)=>phone.charCodeAt(at));
      if(!part||!Array.isArray(part.ids)||part.ids.length<5||part.ids.length>4096||part.ids[0]!==boundary[0]||part.ids[1]!==boundary[1]||part.ids.at(-2)!==boundary[3]||part.ids.at(-1)!==boundary[4]||part.ids.some((value)=>!Number.isInteger(value)||value<0||value>=192)||
        !Array.isArray(part.speedRatios)||part.speedRatios.length!==part.ids.length||part.speedRatios.some((value)=>value!==1)||(part.attribute??null)!==result.words[index].attribute||!Array.isArray(part.sourceIds)||JSON.stringify(part.sourceIds)!==JSON.stringify(source)||!Array.isArray(part.backendIds)||!part.backendIds.length||JSON.stringify(part.backendIds)!==JSON.stringify(mapped[index].ids))throw invalid();
    }
    // 前词末第三声仅放行已对照的无实体双字词组合，其他跨词情况仍拒绝。
    const labels=parts[0].sourceIds.map((value)=>names.get(value));
    if(labels.length<3||labels.some((name)=>typeof name!=='string')||!/_([HML])$/u.test(labels.at(-2))||!/_([HML])$/u.test(labels.at(-1)))throw invalid();
    const third=labels.at(-2).endsWith('_L')&&labels.at(-1).endsWith('_L');
    if(third&&result.words.some((word)=>word.text.length!==2||word.attribute!==null))throw invalid();
    const ids=[...parts[0].ids.slice(0,-2),boundary[2],...parts[1].ids.slice(2)];if(ids.length>4096)throw invalid();
    return Object.freeze({ids:Object.freeze(ids),speedRatios:Object.freeze(ids.map(()=>1)),words:Object.freeze(result.words.map((word,index)=>Object.freeze({text:word.text,sourceIds:Object.freeze([...parts[index].sourceIds]),backendIds:Object.freeze([...parts[index].backendIds])})))});
  }});
}
export function loadNativeTwoHanWordsEncoder(directory){
  const pipeline=loadNativeKindRequestPipeline(directory,{additionalMappingsAbsent:true,otherRecognizersInactive:true,normalizerAttributesAbsent:true});
  const single=loadNativeSingleHanEncoder(directory,{voice:VOICE}),multi=loadNativeHanWordEncoder(directory,{voice:VOICE}),mapping=loadNativePhoneMapping(directory),converter=loadNativePhoneConverter(directory,'ZhCN');
  if(!mapping||!converter)throw invalid();
  return createNativeTwoHanWordsEncoder({pipeline,single,multi,mapPronunciations:(result)=>mapNativeKindPronunciations(result,mapping),converter,
    phoneTable:parsePhoneTable(fs.readFileSync(path.join(directory,'phones.txt'),'utf8'))});
}
