/** 已规范化文本到后分词词链的研究组合；独立运行时不加载DLL。 */
import {loadNativeWordBreaker} from './native_wordbreaker.mjs';
import {loadNativeFstWhitelist} from './native_fst_whitelist.mjs';
import {buildNativeWordChain} from './native_word_chain.mjs';
import {loadNativeTnNetwork} from './native_tn_network.mjs';
import {findNativeNe} from './native_ne_detector.mjs';
import {loadNativePosDefinitions} from './native_pos_definitions.mjs';
import {buildNativePostOrigin} from './native_post_origin.mjs';
import {loadNativePostWordbreaker} from './native_post_wordbreaker.mjs';
import {rewriteNativePostWords} from './native_post_rewrite.mjs';
import {normalizeNativeEntity,containsNativeNormalizerDigit} from './native_normalizer.mjs';
import {stripNativeInlineBreaks} from './native_normalized_origins.mjs';
const invalid=()=>new Error('原后分词组合输入无效或未覆盖');
const nonSpace=/[^\u0000-\u0020\u007f-\u009f\u2000-\u200b\u3000]/u;
export function loadNativePostPipeline(directory,{otherRecognizersInactive=false}={}) {
  if(otherRecognizersInactive!==true)throw invalid();
  const breaker=loadNativeWordBreaker(directory),white=loadNativeFstWhitelist(directory,{positionDependent:true});
  const network=loadNativeTnNetwork(directory,'ZhCN'),definitions=loadNativePosDefinitions(directory,'ZhCN');
  const model=loadNativePostWordbreaker(directory);
  if(!breaker || !white || !network || !definitions || !model)throw invalid();
  const pos=definitions.attributes.find((item)=>item.name.toLowerCase()==='pos');
  const forbidden=definitions.attributes.find((item)=>item.name==='NUM_multiplicative');
  if(!pos || !forbidden)throw invalid();
  const matcher=model.createTemplateMatcher();
  const reconstruct=(source,{base=0}={})=>{
      if(typeof source!=='string' || !source.length || source.length>1024 || source.includes('\0'))throw invalid();
      let position=0;
      const spans=breaker.segment(source).map((text)=>{
        const start=source.indexOf(text,position);
        if(start<0 || nonSpace.test(source.slice(position,start)))throw invalid();
        position=start+text.length;return {start,length:text.length};
      });
      if(nonSpace.test(source.slice(position)))throw invalid();
      const chain=buildNativeWordChain(source,spans,white.findMatches(source),{
        otherRecognizersInactive:true,includeTags:true,includeOffsets:true,
        findEntity:(text)=>findNativeNe(network,text,{posAttributeId:pos.id})
      });
      const before=buildNativePostOrigin(source,chain,{base,defaultTag:definitions.defaultTag});
      const result=rewriteNativePostWords(model,matcher,before,forbidden.id);
      return Object.freeze({chain,before,after:result.words,replacements:result.replacements});
  };
  return Object.freeze({reconstruct,
    prepareProsody(source,{base=0,normalizerAttributesAbsent=false}={}) {
      if(normalizerAttributesAbsent!==true)throw invalid();
      const result=reconstruct(source,{base}),words=[],normalizations=[];
      for(const word of result.after) {
        if(!word.hasAttribute) { words.push(word.text); continue; }
        const entity=result.chain.find((item)=>item.type===1 && ((base+item.start)>>>0)===word.start && item.text===word.text);
        const scope=entity?entity.category:(containsNativeNormalizerDigit(word.text)?'sp:default':null);
        if(!scope)throw invalid();
        const normalized=normalizeNativeEntity(network,word.text,scope);
        normalizations.push(Object.freeze({text:word.text,scope,status:normalized.status,words:normalized.words}));
        if(normalized.status===0)words.push(...stripNativeInlineBreaks(normalized.words).map(item=>item.text));else words.push(word.text);
        if(words.length>1024)throw invalid();
      }
      return Object.freeze({...result,prosodyWords:Object.freeze(words),normalizations:Object.freeze(normalizations)});
    }
  });
}
