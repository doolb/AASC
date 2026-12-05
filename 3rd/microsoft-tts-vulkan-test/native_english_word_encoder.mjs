/** 受限已分词英文的研究性编码器输入；不包含全文分词或生产入口。 */
import fs from 'node:fs';
import path from 'node:path';
import {nativeEnglishToPhones} from './english_frontend.mjs';
import {loadNativeCasePronouncer} from './native_case_pronouncer.mjs';
import {loadNativeLexicon} from './native_lexicon.mjs';
import {analyzeNativePosWords,loadNativePosDefinitions} from './native_pos_definitions.mjs';
import {loadNativePosRules} from './native_pos_rules.mjs';
import {loadNativePhoneConverter} from './native_phone_converter.mjs';
import {loadNativeCrossPhoneMapping} from './native_cross_phone_mapping.mjs';
import {loadNativeSpellout,createNativeSpelloutConverter} from './native_spellout.mjs';
import {parsePhoneTable} from './text_frontend.mjs';

const invalid=()=>new Error('英文单词编码器输入无效或未覆盖');
export function createNativeEnglishWordEncoder({analyze,candidateCount,fallback=null,spellout=null,converter,mapping,phoneTable}={}){
  if(typeof analyze!=='function'||typeof candidateCount!=='function'||fallback!==null&&typeof fallback!=='function'||spellout!==null&&typeof spellout!=='function'||!converter||!Array.isArray(converter.entries)||!mapping||typeof mapping.convert!=='function'||!(phoneTable instanceof Map))throw invalid();
  const names=new Map();
  for(const entry of converter.entries){
    if(!entry||!Number.isInteger(entry.id)||entry.id<1||entry.id>255||typeof entry.name!=='string'||!entry.name||names.has(entry.id))throw invalid();
    names.set(entry.id,entry.name);
  }
  const id=(name)=>{const value=phoneTable.get(name);if(!Number.isInteger(value)||value<0||value>=192)throw invalid();return value;};
  const boundary=['-bos-','br0','br4','~'].map(id);
  return Object.freeze({prepare(word,{speed=0}={}){
    if(typeof word!=='string'||word.length>127||!/^[A-Za-z]+$/u.test(word)||/^[Ww]$/u.test(word)||/^(?:W[A-Z]|[A-Z]W)$/u.test(word)||/^[A-Z]{3,4}$/u.test(word)||speed!==0)throw invalid();
    // 原词写回阶段先处理单字母和双大写；其他词仍使用受限候选路径。
    const useSpellout=/^[A-Za-z]$/u.test(word)||/^[A-Z]{2}$/u.test(word);let sourceIds;
    if(useSpellout){if(!spellout)throw invalid();sourceIds=spellout(word);}
    else {
      const count=candidateCount(word);if(!Number.isInteger(count)||count<0||count>512)throw invalid();
      if(count===0&&fallback)sourceIds=fallback(word);
      else if(count===1){
      const tagged=analyze([word]);
      if(!Array.isArray(tagged)||tagged.length!==1||tagged[0]?.word!==word||typeof tagged[0].phones!=='string'||!tagged[0].phones.length)throw invalid();
      sourceIds=Array.from({length:tagged[0].phones.length},(_,i)=>tagged[0].phones.charCodeAt(i));
      } else throw invalid();
    }
    if(!Array.isArray(sourceIds)||!sourceIds.length||sourceIds.length>384||sourceIds.some((code)=>!Number.isInteger(code)||code<1||code>255))throw invalid();
    const labels=sourceIds.map((code)=>names.get(code));if(labels.some((label)=>!label||label==='&'&&!useSpellout))throw invalid();
    const backend=mapping.convert(sourceIds);
    if(!backend||backend.status!==0||backend.truncated||!Array.isArray(backend.ids)||backend.ids.length!==sourceIds.length||backend.ids.some((code)=>!Number.isInteger(code)||code<1||code>65535))throw invalid();
    // 该写回路径的原 & 在声学输入中对应音节边界；不要改变兼容前端的通用映射。
    const phoneNames=nativeEnglishToPhones(labels.map((label)=>label==='&'?'-':label)),ids=[boundary[0],boundary[1],...phoneNames.map(id),boundary[2],boundary[3]];
    return Object.freeze({ids:Object.freeze(ids),speedRatios:Object.freeze(ids.map(()=>1)),sourceIds:Object.freeze(sourceIds),backendIds:Object.freeze([...backend.ids])});
  }});
}
export function loadNativeEnglishWordEncoder(directory){
  const lexicon=loadNativeLexicon(directory,'EnUS'),definitions=loadNativePosDefinitions(directory,'EnUS'),rules=loadNativePosRules(directory,'EnUS');
  const converter=loadNativePhoneConverter(directory,'EnUS'),mapping=loadNativeCrossPhoneMapping(directory);
  if(!lexicon||!definitions||!rules||!converter||!mapping)throw invalid();
  const phoneTable=parsePhoneTable(fs.readFileSync(path.join(directory,'phones.txt'),'utf8'));
  let casePronouncer=null,spellTable=null,spellConverter=null;
  const fallback=(word)=>{if(!casePronouncer)casePronouncer=loadNativeCasePronouncer(directory);return casePronouncer.prepare(word).phones;};
  const spellout=(word)=>{
    if(!spellConverter){spellTable=loadNativeSpellout(directory);if(!spellTable)throw invalid();spellConverter=createNativeSpelloutConverter(spellTable,converter.lookup('&'));}
    const lengths=Array.from(word,(letter)=>spellTable.lookupCode(letter.charCodeAt(0)).length);
    const expected=lengths.reduce((sum,length)=>sum+length,word.length-1);
    if(lengths.some((length)=>!length)||expected>=384)throw invalid();
    const result=spellConverter.convert(word,384);if(result.status!==0||result.ids.length!==expected)throw invalid();return result.ids;
  };
  return createNativeEnglishWordEncoder({analyze:(words)=>analyzeNativePosWords(words,lexicon,definitions,rules),candidateCount:(word)=>lexicon.pronunciations(word).length,fallback,spellout,converter,mapping,phoneTable});
}
