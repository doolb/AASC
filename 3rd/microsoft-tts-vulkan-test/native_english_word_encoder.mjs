import{isNativeEnglishPronunciationWord}from'./native_english_word_text.mjs';
/** 受限已分词英文的研究性编码器输入；不包含全文分词或生产入口。 */
import fs from 'node:fs';
import path from 'node:path';
import {nativeEnglishToPhones} from './english_frontend.mjs';
import {loadNativeCasePronouncer} from './native_case_pronouncer.mjs';
import {loadNativeCompoundPronouncer} from './native_compound_pronouncer.mjs';
import {loadNativeLexicon} from './native_lexicon.mjs';
import {analyzeNativePosWords,loadNativePosDefinitions,tagNativePosTokens} from './native_pos_definitions.mjs';
import {loadNativePosRules} from './native_pos_rules.mjs';
import {prepareNativeCrossPosCandidates} from './native_cross_pos_candidates.mjs';
import {loadNativeCrossPosMapping} from './native_cross_pos_mapping.mjs';
import {loadNativeCrossWordPronouncer} from './native_cross_word_pronunciation.mjs';
import {loadNativePhoneConverter} from './native_phone_converter.mjs';
import {loadNativeCrossPhoneMapping} from './native_cross_phone_mapping.mjs';
import {loadNativeSpellout,createNativeSpelloutConverter,createNativeSpelloutDecision} from './native_spellout.mjs';
import {loadNativeLts} from './native_lts.mjs';
import {loadNativeSyllables} from './native_syllables.mjs';
import {loadNativeMixlingualLexicon} from './native_mixlingual_lexicon.mjs';
import {loadNativeMixlingualEncoder} from './native_mixlingual_encoder.mjs';
import {parsePhoneTable} from './text_frontend.mjs';

const invalid=()=>new Error('英文单词编码器输入无效或未覆盖');
export function createNativeEnglishWordEncoder({analyze,candidateCount,mixlingual,mixEncoder=null,fallback=null,compound=null,spellout=null,contextual=null,upperUnknown=null,converter,mapping,phoneTable}={}){
  if(typeof analyze!=='function'||typeof candidateCount!=='function'||typeof mixlingual!=='function'||mixEncoder!==null&&typeof mixEncoder!=='function'||fallback!==null&&typeof fallback!=='function'||compound!==null&&typeof compound!=='function'||spellout!==null&&typeof spellout!=='function'||contextual!==null&&typeof contextual!=='function'||upperUnknown!==null&&typeof upperUnknown!=='function'||!converter||!Array.isArray(converter.entries)||!mapping||typeof mapping.convert!=='function'||!(phoneTable instanceof Map))throw invalid();
  const names=new Map();
  for(const entry of converter.entries){
    if(!entry||!Number.isInteger(entry.id)||entry.id<1||entry.id>255||typeof entry.name!=='string'||!entry.name||names.has(entry.id))throw invalid();
    names.set(entry.id,entry.name);
  }
  const id=(name)=>{const value=phoneTable.get(name);if(!Number.isInteger(value)||value<0||value>=192)throw invalid();return value;};
  const boundary=['-bos-','br0','br4','~'].map(id);
  return Object.freeze({prepare(word,{speed=0,tag=undefined}={}){
    if(typeof word!=='string'||word.length>127||(!isNativeEnglishPronunciationWord(word)&&!(/^[\p{P}\p{S}]$/u.test(word)&&candidateCount(word)>0))||speed!==0||tag!==undefined&&(!Number.isInteger(tag)||tag<0||tag>65535))throw invalid();
    // 原混语范围优先覆盖发音；不能在未覆盖或委托失败时落回普通英文路径。
    const mixed=mixlingual(word);
    if(mixed!==null){
      if(!Array.isArray(mixed)||!mixed.length||mixed.length>384||mixed.some((value)=>!Number.isInteger(value)||value<1||value>65535)||!mixEncoder)throw invalid();
      const result=mixEncoder(word,{speed});
      if(!result||!Array.isArray(result.backendIds)||JSON.stringify(result.backendIds)!==JSON.stringify(mixed)||!Array.isArray(result.ids)||!result.ids.length||result.ids.length>4096||
        result.ids.some((value)=>!Number.isInteger(value)||value<0||value>=192)||!Array.isArray(result.speedRatios)||result.speedRatios.length!==result.ids.length||result.speedRatios.some((value)=>value!==1))throw invalid();
      return Object.freeze({ids:Object.freeze([...result.ids]),speedRatios:Object.freeze([...result.speedRatios]),backendIds:Object.freeze([...result.backendIds])});
    }
    const upper=/^[A-Z]{3,}$/u.test(word);
    // 原词写回阶段先处理单字母和双大写；其他词仍使用受限候选路径。
    let useSpellout=/^[A-Za-z]$/u.test(word)||/^[A-Z]{2}$/u.test(word),useCompound=false,useLexical=false,sourceIds;
    if(useSpellout){if(!spellout)throw invalid();sourceIds=spellout(word);}
    else {
      const count=candidateCount(word);if(!Number.isInteger(count)||count<0||count>512)throw invalid();
      useLexical=count>0;
      if(word.includes("'")&&count===0)throw invalid();
      const compoundIds=count===0&&compound&&/^(?:[A-Z]+|[A-Z]?[a-z]+)$/u.test(word)?compound(word):null;
      if(compoundIds!==null){sourceIds=compoundIds;useCompound=true;}
      else if(upper&&count===0){
        if(!upperUnknown){if(word.length>4||!spellout)throw invalid();useSpellout=true;sourceIds=spellout(word);}
        else {const result=upperUnknown(word);if(!result||typeof result.spellout!=='boolean')throw invalid();useSpellout=result.spellout;sourceIds=result.sourceIds;}
      }
      else if(count>1){if(!contextual)throw invalid();sourceIds=contextual(word,tag);}
      else if(count===0&&fallback)sourceIds=fallback(word);
      else if(count===1){
        // 原source10对单候选同样按跨语言词性匹配并回退首候选；不再对café等unknown(50)词孤立重跑EnUS词性。
        if(contextual)sourceIds=contextual(word,tag);
        else {
          const tagged=analyze([word]);
          if(!Array.isArray(tagged)||tagged.length!==1||tagged[0]?.word!==word||typeof tagged[0].phones!=='string'||!tagged[0].phones.length)throw invalid();
          sourceIds=Array.from({length:tagged[0].phones.length},(_,i)=>tagged[0].phones.charCodeAt(i));
        }
      } else throw invalid();
    }
    if(!Array.isArray(sourceIds)||!sourceIds.length||sourceIds.length>384||sourceIds.some((code)=>!Number.isInteger(code)||code<1||code>255))throw invalid();
    const labels=sourceIds.map((code)=>names.get(code));if(labels.some((label)=>!label||label==='&'&&!useSpellout&&!useCompound&&!useLexical))throw invalid();
    const backend=mapping.convert(sourceIds);
    if(!backend||backend.status!==0||backend.truncated||!Array.isArray(backend.ids)||backend.ids.length!==sourceIds.length||backend.ids.some((code)=>!Number.isInteger(code)||code<1||code>65535))throw invalid();
    // 该写回路径的原 & 在声学输入中对应音节边界；不要改变兼容前端的通用映射。
    const phoneNames=nativeEnglishToPhones(labels.map((label)=>label==='&'?'-':label)),ids=[boundary[0],boundary[1],...phoneNames.map(id),boundary[2],boundary[3]];
    return Object.freeze({ids:Object.freeze(ids),speedRatios:Object.freeze(ids.map(()=>1)),sourceIds:Object.freeze(sourceIds),backendIds:Object.freeze([...backend.ids])});
  }});
}
export function loadNativeEnglishWordEncoder(directory){
  const lexicon=loadNativeLexicon(directory,'EnUS'),definitions=loadNativePosDefinitions(directory,'EnUS'),rules=loadNativePosRules(directory,'EnUS');
  const converter=loadNativePhoneConverter(directory,'EnUS'),mapping=loadNativeCrossPhoneMapping(directory),mixed=loadNativeMixlingualLexicon(directory);
  if(!lexicon||!definitions||!rules||!converter||!mapping||!mixed)throw invalid();
  const phoneTable=parsePhoneTable(fs.readFileSync(path.join(directory,'phones.txt'),'utf8'));
  let casePronouncer=null,compoundPronouncer=null,spellTable=null,spellConverter=null,mixedEncoder=null,upperContext=null,spellDecision=null,lts=null,syllables=null;
  const ltsSource=(word)=>{
    if(!lts)lts=loadNativeLts(directory);if(!syllables)syllables=loadNativeSyllables(directory,'EnUS');if(!lts||!syllables)throw invalid();
    const pronunciation=lts.pronounce(word).trim();if(!pronunciation)throw invalid();
    return syllables.syllabify(pronunciation.split(/\s+/u)).map((name)=>converter.lookup(name));
  };
  const fallback=(word)=>{
    if(/^[a-z]+$/u.test(word))return ltsSource(word);
    if(!casePronouncer)casePronouncer=loadNativeCasePronouncer(directory);
    const result=casePronouncer.tryPrepare(word);if(!result)return ltsSource(word);
    // 原大小写提供者先组合片段，后续才整词重建音节；复合词分界不走此分支。
    if(!syllables)syllables=loadNativeSyllables(directory,'EnUS');if(!syllables)throw invalid();return syllables.completeIds([...result.phones]);
  };
  const compound=(word)=>{
    if(!compoundPronouncer)compoundPronouncer=loadNativeCompoundPronouncer(directory);if(!compoundPronouncer)throw invalid();
    const result=compoundPronouncer.prepare(word);if(result.status===1)return null;if(result.status!==0)throw invalid();
    if(!syllables)syllables=loadNativeSyllables(directory,'EnUS');if(!syllables)throw invalid();return syllables.completeIds(result.phones);
  };
  const spellout=(word)=>{
    if(!spellConverter){spellTable=loadNativeSpellout(directory);if(!spellTable)throw invalid();spellConverter=createNativeSpelloutConverter(spellTable,converter.lookup('&'));}
    const lengths=Array.from(word,(letter)=>spellTable.lookupCode(letter.charCodeAt(0)).length);
    const expected=lengths.reduce((sum,length)=>sum+length,word.length-1);
    if(lengths.some((length)=>!length)||expected>=384)throw invalid();
    const result=spellConverter.convert(word,384);if(result.status!==0||result.ids.length!==expected)throw invalid();return result.ids;
  };
  const mixEncoder=(word,options)=>{if(!mixedEncoder)mixedEncoder=loadNativeMixlingualEncoder(directory);return mixedEncoder.prepare(word,options);};
  const contextual=(word,providedTag)=>{
    // 原英文候选须先映射中文词性，再按单词上下文选择；不使用英文词性代替。
    if(!upperContext){
      const target=loadNativePosDefinitions(directory,'ZhCN'),targetRules=loadNativePosRules(directory,'ZhCN'),posMapping=loadNativeCrossPosMapping(directory),pronouncer=loadNativeCrossWordPronouncer(directory);
      if(!target||!targetRules||!posMapping||!pronouncer)throw invalid();upperContext={target,targetRules,posMapping,pronouncer};
    }
    const {target,targetRules,posMapping,pronouncer}=upperContext;
    if(providedTag!==undefined)return pronouncer.prepare(word,providedTag).sourceIds;
    const candidates=prepareNativeCrossPosCandidates(lexicon,word,definitions,target,posMapping);
    const tagged=tagNativePosTokens([{word,tag:target.defaultTag,kind:0,...candidates}],target,targetRules);
    if(!Array.isArray(tagged)||tagged.length!==1||tagged[0].word!==word||!Number.isInteger(tagged[0].tag))throw invalid();
    return pronouncer.prepare(word,tagged[0].tag).sourceIds;
  };
  const upperUnknown=(word)=>{
    // 原大小写网络优先于模式4；显式发音注解和拼读片段必须先组合，再补齐组内音节。
    if(!casePronouncer)casePronouncer=loadNativeCasePronouncer(directory);
    const result=casePronouncer.tryPrepare(word);
    if(result){if(!syllables)syllables=loadNativeSyllables(directory,'EnUS');if(!syllables)throw invalid();return {spellout:false,sourceIds:syllables.completeIds([...result.phones])};}
    if(word.length<=4)return {spellout:true,sourceIds:spellout(word)};
    // 网络精确未命中时，模式4按原资源类别选择拼读，否则使用LTS及原音节切分。
    if(!spellTable){spellTable=loadNativeSpellout(directory);if(!spellTable)throw invalid();}
    if(!spellDecision)spellDecision=createNativeSpelloutDecision(spellTable);
    if(spellDecision.shouldSpell(word))return {spellout:true,sourceIds:spellout(word)};
    return {spellout:false,sourceIds:ltsSource(word)};
  };
  return createNativeEnglishWordEncoder({analyze:(words)=>analyzeNativePosWords(words,lexicon,definitions,rules),candidateCount:(word)=>lexicon.pronunciations(word).length,mixlingual:(word)=>mixed.lookup(word),mixEncoder,fallback,compound,spellout,contextual,upperUnknown,converter,mapping,phoneTable});
}
