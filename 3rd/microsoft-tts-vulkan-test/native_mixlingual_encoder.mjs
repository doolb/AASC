/** 受限混语单词的研究性编码器输入；不承担整句韵律或生产服务。 */
import fs from 'node:fs';import path from 'node:path';
import {loadLanguageResource} from './language_resources.mjs';
import {parseNativePhoneMappingPairs} from './native_phone_mapping.mjs';
import {loadNativePhoneConverter} from './native_phone_converter.mjs';
import {loadNativeMixlingualLexicon} from './native_mixlingual_lexicon.mjs';
import {parsePhoneTable} from './text_frontend.mjs';
import {nativeEnglishToPhones} from './english_frontend.mjs';
const TYPE='5bb4a3fe01e9f1408e0b20e5466aa361',INSTANCE='01078deafdb34642983625c15b96230d';
const invalid=()=>new Error('混语单词编码器输入无效或未覆盖');

/** 反查仅返回唯一名称；两个语言映射发生歧义时不能擅自选择。 */
export function createNativeBackendNameMapping(groups){
  if(!Array.isArray(groups)||!groups.length)throw invalid();const names=new Map();
  for(const group of groups){
    if(!group||!Array.isArray(group.pairs)||!Array.isArray(group.entries)||group.language!==undefined&&!['Native','en-US'].includes(group.language))throw invalid();
    const source=new Map();for(const entry of group.entries){
      if(!entry||!Number.isInteger(entry.id)||entry.id<1||entry.id>255||typeof entry.name!=='string'||!entry.name||source.has(entry.id))throw invalid();
      let name=entry.name.toLowerCase();
      if(group.language==='en-US'&&name!=='-'&&name!=='&'){
        try{const converted=nativeEnglishToPhones([name]);if(converted.length!==1)throw invalid();name=converted[0];}catch(error){
          // 单独的重音和未覆盖名称保留原值；其他错误不能被当作正常回退。
          if(!['原英文发音重音位置无效','原英文发音包含未映射音素'].includes(error?.message))throw error;
        }
      }
      source.set(entry.id,name);
    }
    for(const pair of group.pairs){
      if(!Array.isArray(pair)||pair.length!==2||!Number.isInteger(pair[0])||!Number.isInteger(pair[1])||pair[1]<1||pair[1]>65535)throw invalid();
      const name=source.get(pair[0]);if(!name)throw invalid();
      if(!names.has(pair[1]))names.set(pair[1],new Set());names.get(pair[1]).add(name);
    }
  }
  return Object.freeze({resolve(id){
    if(!Number.isInteger(id)||id<1||id>65535)throw invalid();const candidates=names.get(id);
    return candidates?.size===1?[...candidates][0]:null;
  }});
}
export function createNativeMixlingualEncoder({lexicon,mapping,phoneTable}={}){
  if(!lexicon||typeof lexicon.lookup!=='function'||!mapping||typeof mapping.resolve!=='function'||!(phoneTable instanceof Map))throw invalid();
  const id=(name)=>{const value=phoneTable.get(name);if(!Number.isInteger(value)||value<0||value>=192)throw invalid();return value;};
  const boundary=['-bos-','br0','br4','~'].map(id);
  return Object.freeze({prepare(word,{speed=0}={}){
    if(typeof word!=='string'||(!/^[A-Za-z]{1,127}$/u.test(word)&&!/^[\p{P}\p{S}]$/u.test(word))||speed!==0)throw invalid();
    const backendIds=lexicon.lookup(word);if(!Array.isArray(backendIds)||!backendIds.length||backendIds.length>384)throw invalid();
    const tokens=[];for(const code of backendIds){
      let name=mapping.resolve(code);if(typeof name!=='string'||!/^[a-z0-9_&-]+$/u.test(name))throw invalid();
      if(name==='&')name='-';
      if(name==='1'||name==='2'){
        const previous=tokens.at(-1);if(!previous||previous.name==='-'||previous.stressed)throw invalid();
        previous.name+=name;previous.stressed=true;
      }else tokens.push({name,stressed:false});
    }
    const voice=[];for(const token of tokens){
      const value=phoneTable.get(token.name);
      // 原名称表查不到重音变体时跳过；其他未知名称仍明确拒绝。
      if(value===undefined&&token.stressed)continue;
      if(!Number.isInteger(value)||value<0||value>=192)throw invalid();voice.push(value);
    }
    if(!voice.length||voice.every((value)=>value===phoneTable.get('-')))throw invalid();
    const ids=[boundary[0],boundary[1],...voice,boundary[2],boundary[3]];
    return Object.freeze({ids:Object.freeze(ids),speedRatios:Object.freeze(ids.map(()=>1)),backendIds:Object.freeze([...backendIds])});
  }});
}
export function loadNativeMixlingualEncoder(directory){
  const lexicon=loadNativeMixlingualLexicon(directory),native=loadNativePhoneConverter(directory,'ZhCN'),english=loadNativePhoneConverter(directory,'EnUS');
  const bytes=loadLanguageResource(directory,'MSTTSLocZhCN.dat',TYPE,INSTANCE,1024*1024);
  if(!lexicon||!native||!english||!bytes)throw invalid();
  const mapping=createNativeBackendNameMapping([{language:'Native',pairs:parseNativePhoneMappingPairs(bytes),entries:native.entries},
    {language:'en-US',pairs:parseNativePhoneMappingPairs(bytes,{language:'en-US'}),entries:english.entries}]);
  return createNativeMixlingualEncoder({lexicon,mapping,phoneTable:parsePhoneTable(fs.readFileSync(path.join(directory,'phones.txt'),'utf8'))});
}
