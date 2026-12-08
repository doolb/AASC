import {prepareNativeSsmlPost} from './native_ssml_context.mjs';
import{isNativeEnglishPronunciationWord,isNativeEnglishPosWord}from'./native_english_word_text.mjs';
import{loadNativeMixlingualLexicon}from'./native_mixlingual_lexicon.mjs';
import {createNativeHanLexicalFallback} from './native_han_lexical_fallback.mjs';
import {projectNativeNormalizedOrigins}from'./native_normalized_origins.mjs';
import {selectNativePronunciation}from'./native_lexicon.mjs';
import {isNativeHanContextText}from'./native_han_request_text.mjs';
/** 普通中文请求到类别词链的研究组合；按原工作者SSML模板计算来源起点。 */
import {prepareNativeInputText} from './native_input_prepare.mjs';
import {loadNativePostPipeline} from './native_post_pipeline.mjs';
import {loadNativeLexicon} from './native_lexicon.mjs';
import {loadNativePosDefinitions,analyzeNativePosWords,prepareNativePosCandidates,tagNativePosTokens} from './native_pos_definitions.mjs';
import {prepareNativeCrossPosCandidates} from './native_cross_pos_candidates.mjs';
import {loadNativeCrossPosMapping} from './native_cross_pos_mapping.mjs';
import {loadNativeEnglishWordEncoder} from './native_english_word_encoder.mjs';
import {projectNativeEnglishContextSource} from './native_english_context_source.mjs';
import {loadNativePosRules} from './native_pos_rules.mjs';
import {loadNativeKindTable} from './native_kind_table.mjs';
import {classifyNativeKindSentence} from './native_kind_sentence.mjs';
import {nativeWorkerSsmlTextOffset,nativeWorkerSsmlSegmentOffsets} from './native_worker_ssml.mjs';
import {loadNativeSentenceSpecialResource} from './native_sentence_special_resource.mjs';
import {projectNativeSingleWordBreak,projectNativeHanTerminalBreak} from './native_sentence_break.mjs';
import {loadNativePronunciationRules,createNativePronunciationRuleEngine} from './native_pronunciation_rules.mjs';
import {loadNativePhoneConverter} from './native_phone_converter.mjs';
import {loadNativeCrfModels} from './native_crf.mjs';
import {loadNativePolyphonyThresholds,loadNativePolyphonyRnn,flattenNativePolyphonyTokens,selectNativePolyphonyCandidate} from './native_polyphony_rnn.mjs';
import {createNativeContextPronunciation} from './native_context_pronunciation.mjs';
import {loadNativePhoneComparator} from './native_phone_compare.mjs';
import {createNativeRnnPronunciationWriter} from './native_rnn_writeback.mjs';
const invalid=()=>new Error('请求到类别词链输入无效或未覆盖');
const segmentBase=(voice,speed,sourceBase)=>{
  const normal=nativeWorkerSsmlTextOffset(voice,speed);
  if(sourceBase===undefined)return normal;
  if(!Number.isInteger(sourceBase)||sourceBase<normal||sourceBase>0xffffffff-65536)throw invalid();
  return sourceBase;
};
/** 不读取原拆段的受限中文请求分段；其他输入明确拒绝。 */
export function splitNativeKindRequest(text,{special}={}){
  // 默认短中文单段的普通标点不触发中途拆句；特殊词分支仍由原词表保护。
  if(isNativeHanContextText(text)&&special){
    const words=text.match(/[\u4e00-\u9fa5]+/gu);if(!words||special.entries.some(entry=>words.some(word=>word.startsWith(entry))))throw invalid();
    return [text];
  }
  if(typeof text!=='string'||!special||text.length>499||!/^[\u4e00-\u9fa5]+(?:[。！][\u4e00-\u9fa5]+)?[。！]?$/u.test(text))throw invalid();
  if(/^[\u4e00-\u9fa5]+$/u.test(text)){
    const scan=projectNativeSingleWordBreak(text,{special});if(scan.length!==text.length||scan.flag!==0)throw invalid();return [text];
  }
  const first=projectNativeHanTerminalBreak(text,{special});if(first.flag!==1||first.length<1||first.length>text.length)throw invalid();
  if(first.length===text.length)return [text];
  const head=text.slice(0,first.length),tail=text.slice(first.length),last=/[。！]$/u.test(tail)?projectNativeHanTerminalBreak(tail,{special}):projectNativeSingleWordBreak(tail,{special});
  if(last.length!==tail.length||last.flag!==Number(/[。！]$/u.test(tail)))throw invalid();return [head,tail];
}
/** 英文仅覆盖单个 ASCII 字母普通词，并独立核验词元和 EOF。 */
export function splitNativeEnglishKindRequest(text,{special}={}){
  if(typeof text!=='string'||text.length>127||!/^[A-Za-z]+$/u.test(text)||!special)throw invalid();
  const scan=projectNativeSingleWordBreak(text,{special});if(scan.length!==text.length||scan.flag!==0)throw invalid();
  return [text];
}
/** 将独立词性候选转换为原后端码；未覆盖的词对象明确拒绝。 */
export function mapNativeKindPronunciations(result,mapping){
  if(!result||!result.post||!Array.isArray(result.post.after)||!Array.isArray(result.tagged)||(result.origins??result.post.after).length!==result.tagged.length||!mapping||typeof mapping.convert!=='function')throw invalid();
  const output=[],sourceWords=result.origins??result.post.after;
  if(!Array.isArray(sourceWords)||sourceWords.length!==result.tagged.length)throw invalid();
  for(let i=0;i<result.tagged.length;i++){
    const initial=result.tagged[i],word=result.pronunciations?.[i]??initial,text=sourceWords[i]?.text;
    if(!initial||initial.word!==text||!word||word.word!==text||result.pronunciations!==undefined&&(!Array.isArray(result.pronunciations)||result.pronunciations.length!==result.tagged.length||word.tag!==initial.tag||word.initialPhones!==initial.phones))throw invalid();
    if(text==='。'||text==='！'||text==='!')continue;
    if(/^[,.!?;:、…]$/u.test(text)&&result.classification?.words?.[i]?.text===text&&(result.classification.words[i].kind===1||text==='.'&&result.classification.words[i].kind===0)&&word.phones===null)continue;
    if(typeof text!=='string'||!/^[\u4e00-\u9fa5]+$/u.test(text)||typeof word.phones!=='string'||!word.phones.length)throw invalid();
    const source=Array.from({length:word.phones.length},(_,index)=>word.phones.charCodeAt(index)),mapped=mapping.convert(source);
    if(!mapped||mapped.status!==0||mapped.truncated||!Array.isArray(mapped.ids)||!mapped.ids.length)throw invalid();
    output.push({index:i,ids:mapped.ids});
  }
  return output;
}
/** 仅接受原文本和词数量保持不变的实体规范化。 */
export function collectNativeKindAttributes(result){
  if(!result||!Array.isArray(result.after)||!Array.isArray(result.prosodyWords)||!Array.isArray(result.chain)||!Array.isArray(result.normalizations)||
    result.after.length!==result.prosodyWords.length||result.after.some((word,i)=>!word||word.kind!==0||word.tag!==65535||typeof word.hasAttribute!=='boolean'||word.text!==result.prosodyWords[i]))throw invalid();
  let normIndex=0;
  const attributes=result.after.map((word)=>{
    if(!word.hasAttribute)return null;
    const entities=result.chain.filter((item)=>item.type===1&&item.start===word.start&&item.text===word.text),normalization=result.normalizations[normIndex++];
    if(entities.length!==1||typeof entities[0].category!=='string'||!entities[0].category.length||entities[0].category.length>256||entities[0].category.includes('\0')||!normalization||normalization.text!==word.text||normalization.scope!==entities[0].category||!Array.isArray(normalization.words)||
      !(normalization.status===1&&normalization.words.length===0||normalization.status===0&&normalization.words.length===1&&normalization.words[0]===word.text))throw invalid();
    return entities[0].category;
  });
  if(normIndex!==result.normalizations.length)throw invalid();return attributes;
}
export function loadNativeKindRequestPipeline(directory,{additionalMappingsAbsent=false,otherRecognizersInactive=false,normalizerAttributesAbsent=false}={}){
  if(additionalMappingsAbsent!==true||otherRecognizersInactive!==true||normalizerAttributesAbsent!==true)throw invalid();
  const post=loadNativePostPipeline(directory,{otherRecognizersInactive:true}),lexicon=loadNativeLexicon(directory,'ZhCN');
  const definitions=loadNativePosDefinitions(directory,'ZhCN'),rules=loadNativePosRules(directory,'ZhCN'),table=loadNativeKindTable(directory,'ZhCN'),special=loadNativeSentenceSpecialResource(directory);
  if(!post||!lexicon||!definitions||!rules||!table||!special)throw invalid();
  // 纯英文词性上下文不需要分配中文发音模型；首次中文请求再加载并串行复用。
  let pronunciation=null;
  const getPronunciation=()=>{
    if(!pronunciation){
      const table=loadNativePronunciationRules(directory),converter=loadNativePhoneConverter(directory,'ZhCN'),models=loadNativeCrfModels(directory,'ZhCN'),rnnThresholds=loadNativePolyphonyThresholds(directory),comparator=loadNativePhoneComparator(directory,'ZhCN');
      if(!table||!converter||!models||!rnnThresholds||!comparator)throw invalid();
      const rnnWriteback=createNativeRnnPronunciationWriter({lexicon,converter,comparator});
      let rnn=null;
      const rnnCandidates=(words)=>{
        if(words.some(word=>!word||(!/^(?:[\u4e00-\u9fa5]+|[\p{N}\p{P}\p{S}])$/u.test(word.text)&&!((word.english===true||word.primaryLatin===true)&&isNativeEnglishPronunciationWord(word.text)))||word.scope||![0,1].includes(word.kind)||word.language!==2052))throw invalid();
        rnn??=loadNativePolyphonyRnn(directory);if(!rnn)throw invalid();
        const flattened=flattenNativePolyphonyTokens(words),predictions=rnn.predictDetails(flattened.symbols);
        if(predictions.length!==flattened.symbols.length)throw invalid();
        return words.map((word,index)=>{
          if(!rnnThresholds.has(word.text))return null;
          const span=flattened.spans[index];if(span.count!==1)throw invalid();
          const prediction=predictions[span.start];return {...prediction,text:selectNativePolyphonyCandidate(rnnThresholds,word.text,prediction)};
        });
      };
      pronunciation={fallback:createNativeHanLexicalFallback({lexicon,converter}),rules:createNativePronunciationRuleEngine({table,definitions,converter}),context:createNativeContextPronunciation({models,rnnThresholds,converter,rnnCandidates,rnnWriteback})};
    }
    return pronunciation;
  };
  const runSegment=(raw,base)=>{
    if(typeof raw!=='string'||!raw.length||raw.length>500||!/^[\p{Script=Han}\p{P}\s]+$/u.test(raw))throw invalid();
    const source=prepareNativeInputText(raw,{additionalMappingsAbsent:true});
    const result=post.prepareProsody(source,{normalizerAttributesAbsent:true});
    const attributes=collectNativeKindAttributes(result);
    const tagged=analyzeNativePosWords(result.prosodyWords,lexicon,definitions,rules);
    const words=result.after.map((word,i)=>({text:word.text,language:2052,kind:0,subtype:8,tag:tagged[i].tag,
      start:(base+word.start)>>>0,length:word.sourceLength,attribute:attributes[i],groupFirst:-1,normalSkip:0,sourceSpanNodes:0,pronNonempty:0}));
    const classification=classifyNativeKindSentence(table,definitions,words),pronunciationWords=classification.words;
    const pronunciation=getPronunciation(),lexicalPronunciations=pronunciation.fallback.prepare(pronunciationWords,tagged),fcsPronunciations=pronunciation.rules.prepare(pronunciationWords,lexicalPronunciations);
    return {source,base,post:result,tagged,words,classification,lexicalPronunciations,fcsPronunciations,pronunciations:pronunciation.context.prepare(pronunciationWords,fcsPronunciations)};
  };
  // 英文入口只接受已经证实词链文本与属性均不变的单个字母词；不推广到英文整句。
  let english=null;
  const getEnglish=()=>{
    if(!english){
      const lexicon=loadNativeLexicon(directory,'EnUS'),source=loadNativePosDefinitions(directory,'EnUS'),mapping=loadNativeCrossPosMapping(directory),encoder=loadNativeEnglishWordEncoder(directory);
      const mixlingual=loadNativeMixlingualLexicon(directory);if(!lexicon||!source||!mapping||!encoder||!mixlingual)throw invalid();english={lexicon,source,mapping,encoder,mixlingual};
    }
    return english;
  };
  const runEnglishRequest=(raw,{voice,speed,sourceBase}={})=>{
    if(speed!==0)throw invalid();
    splitNativeEnglishKindRequest(raw,{special});
    getEnglish();
    const base=segmentBase(voice,speed,sourceBase),source=prepareNativeInputText(raw,{additionalMappingsAbsent:true});
    const result=post.prepareProsody(source,{normalizerAttributesAbsent:true}),attributes=collectNativeKindAttributes(result);
    if(source!==raw||result.after.length!==1||result.prosodyWords.length!==1||result.prosodyWords[0]!==raw||attributes[0]!==null)throw invalid();
    const candidates=prepareNativeCrossPosCandidates(english.lexicon,raw,english.source,definitions,english.mapping);
    const tagged=tagNativePosTokens([{word:raw,tag:definitions.defaultTag,kind:0,...candidates}],definitions,rules);
    if(tagged.length!==1)throw invalid();const encoded=english.encoder.prepare(raw,{speed});
    const words=result.after.map((word,i)=>({text:word.text,language:2052,kind:0,subtype:8,tag:tagged[i].tag,
      start:(base+word.start)>>>0,length:word.sourceLength,attribute:attributes[i],groupFirst:-1,normalSkip:0,sourceSpanNodes:0,pronNonempty:0}));
    return [{source,base,post:result,tagged,words,encoded,classification:classifyNativeKindSentence(table,definitions,words)}];
  };
  // 仅处理调用方已拆出的单段，跨词发音、断句和声学输入仍未覆盖。
  const runEnglishSegment=(raw,{voice,speed,sourceBase}={})=>{
    if(typeof raw!=='string'||raw.length>127||!/[A-Za-z]/u.test(raw)||!/^[A-Za-z ,.?!]+$/u.test(raw)||speed!==0||voice!=='Microsoft Xiaoxiao (Natural) - Chinese (Simplified, China)')throw invalid();
    const english=getEnglish(),base=segmentBase(voice,speed,sourceBase),source=prepareNativeInputText(raw,{additionalMappingsAbsent:true});
    const result=post.prepareProsody(source,{normalizerAttributesAbsent:true}),attributes=collectNativeKindAttributes(result);
    if(source!==raw||!result.prosodyWords.length||result.prosodyWords.length>64||attributes.some((attribute)=>attribute!==null))throw invalid();
    const tokens=result.prosodyWords.map((word)=>{
      if(!/^(?:[A-Za-z]+|[,.?!])$/u.test(word))throw invalid();
      const candidates=/^[A-Za-z]+$/u.test(word)?prepareNativeCrossPosCandidates(english.lexicon,word,english.source,definitions,english.mapping):prepareNativePosCandidates(lexicon,word,definitions);
      return {word,tag:definitions.defaultTag,kind:0,...candidates};
    });
    const tagged=tagNativePosTokens(tokens,definitions,rules);
    const words=result.after.map((word,i)=>({text:word.text,language:2052,kind:0,subtype:8,tag:tagged[i].tag,
      start:(base+word.start)>>>0,length:word.sourceLength,attribute:attributes[i],groupFirst:-1,normalSkip:0,sourceSpanNodes:0,pronNonempty:0}));
    return {source,base,post:result,tagged,words,classification:classifyNativeKindSentence(table,definitions,words)};
  };
  // 规范化来源桥先作为研究入口，不能用原分类词链充当独立输入。
  const runPreparedSegment=(raw,{voice,speed,sourceBase,withPronunciations=false,ssmlContext=null}={},mixed=false)=>{
    if(typeof raw!=='string'||!raw.length||raw.length>(mixed?500:127)||!(mixed?/^[\p{L}\p{M}\p{N}\p{P}\p{S}\s]+$/u:/^[\p{Script=Han}0-9\uff10-\uff19\p{P}\s+%]+$/u).test(raw)||speed!==0||typeof withPronunciations!=='boolean')throw invalid();
    const base=segmentBase(voice,speed,sourceBase),source=prepareNativeInputText(raw,{additionalMappingsAbsent:true}),result=ssmlContext===null?post.prepareProsody(source,{normalizerAttributesAbsent:true}):prepareNativeSsmlPost(post,source,ssmlContext.nodes);
    const isEnglish=word=>mixed&&isNativeEnglishPronunciationWord(word);
    const tokenize=items=>items.map(word=>{
      const foreign=mixed&&word.normalizedOrigin!==true&&isNativeEnglishPosWord(word.text),en=foreign?getEnglish():null;
      let candidates=foreign?prepareNativeCrossPosCandidates(en.lexicon,word.text,en.source,definitions,en.mapping):prepareNativePosCandidates(lexicon,word.text,definitions);
      if(mixed&&word.normalizedOrigin!==true&&!foreign&&!candidates.candidates.length&&!/\p{Script=Han}/u.test(word.text)){
        const fallback=getEnglish();
        candidates=prepareNativeCrossPosCandidates(fallback.lexicon,word.text,fallback.source,definitions,fallback.mapping);
      }
      return {word:word.text,tag:word.tag===65535?definitions.defaultTag:word.tag,kind:word.tag===65535||word.tag===definitions.defaultTag?0:3,...candidates};
    });
    const posPasses=[],tagPass=items=>{
      const tokens=tokenize(items),after=tagNativePosTokens(tokens,definitions,rules),fields=token=>({word:token.word,tag:token.tag,kind:token.kind,variants:[...token.variants],candidates:[...token.candidates]});
      posPasses.push({before:tokens.map(fields),after:after.map(fields)});return after;
    };
    const rawTagged=tagPass(result.after),origins=projectNativeNormalizedOrigins(result,{sourceTags:rawTagged.map(token=>token.tag)}),selected=[];
    for(let index=0;index<origins.length;){
      const origin=origins[index];
      if(!origin.normalizedOrigin){
        const sourceIndex=result.after.findIndex(word=>word.start===origin.start&&word.sourceLength===origin.length&&word.text===origin.text);
        if(sourceIndex<0)throw invalid();selected.push({...rawTagged[sourceIndex],word:origin.text});index++;continue;
      }
      let end=index;while(origins[end]?.normalizedContinues===true)end++;
      if(!origins[end]||origins.slice(index,end+1).some(word=>!word.normalizedOrigin||word.start!==origin.start||word.length!==origin.length||word.attribute!==origin.attribute))throw invalid();
      selected.push(...tagPass(origins.slice(index,end+1)));index=end+1;
    }
    const primaryPhones=selected.map(token=>selectNativePronunciation(lexicon.pronunciations(token.word),token.tag));
    // 主词典已有读音先保留；混语词典（ZhCN.mixlingual.dat）命中后写回，含单字符混语符号（如@）。
    const external=selected.map((token,index)=>isEnglish(token.word)?(primaryPhones[index]===null||getEnglish().mixlingual.lookup(token.word)!==null):(mixed&&primaryPhones[index]===null&&/^[\p{P}\p{S}]$/u.test(token.word)&&getEnglish().mixlingual.lookup(token.word)!==null));
    const englishEncodings=selected.map((token,index)=>withPronunciations&&external[index]?getEnglish().encoder.prepare(token.word,{speed,tag:token.tag}):null);
    const englishContextSources=selected.map((token,index)=>{
      if(!withPronunciations||!(isEnglish(token.word)||external[index]))return null;
      if(primaryPhones[index]!==null)return Array.from(primaryPhones[index],unit=>unit.charCodeAt(0));
      return projectNativeEnglishContextSource(getEnglish().lexicon,token.word,token.tag,englishEncodings[index]);
    });
    const tagged=selected.map((token,index)=>({...token,phones:(isEnglish(token.word)||external[index])?englishContextSources[index]?String.fromCharCode(...englishContextSources[index]):null:primaryPhones[index]}));
    const words=origins.map((word,index)=>({...word,...(external[index]?{english:true,englishSourceReady:englishContextSources[index]!==null}:isEnglish(word.text)?{primaryLatin:true}:{}),language:2052,kind:0,subtype:8,tag:tagged[index].tag,start:(base+word.start)>>>0,groupFirst:-1,normalSkip:0,sourceSpanNodes:0,pronNonempty:0}));
    const output={source,base,post:result,origins,rawTagged,tagged,words,englishEncodings,englishContextSources,posPasses,classification:classifyNativeKindSentence(table,definitions,words)};
    if(!withPronunciations)return output;
    const pronunciationWords=output.classification.words,pronunciation=getPronunciation(),lexicalPronunciations=pronunciation.fallback.prepare(pronunciationWords,tagged),fcsPronunciations=pronunciation.rules.prepare(pronunciationWords,lexicalPronunciations);
    return {...output,lexicalPronunciations,fcsPronunciations,pronunciations:pronunciation.context.prepare(pronunciationWords,fcsPronunciations)};
  };
  const runNormalizedSegment=(raw,options)=>runPreparedSegment(raw,options),runMixedSegment=(raw,options)=>runPreparedSegment(raw,options,true);
  const runSegments=(segments,{voice,speed}={})=>{
    const offsets=nativeWorkerSsmlSegmentOffsets(segments,voice,speed);return segments.map((raw,index)=>runSegment(raw,offsets[index]));
  };
  return Object.freeze({modelSize:table.byteLength,defaultTag:definitions.defaultTag,
    run(raw,{voice,speed,sourceBase}={}){return runSegment(raw,segmentBase(voice,speed,sourceBase));},runSegments,
    split(raw){return splitNativeKindRequest(raw,{special});},
    runRequest(raw,options){return runSegments(splitNativeKindRequest(raw,{special}),options);},runEnglishRequest,runEnglishSegment,runNormalizedSegment,runMixedSegment
  });
}
