/** 原普通晓晓模板的标点/句尾状态连接；不接受锁、special或结构化对象。 */
import {applyNativePunctuationChain}from'./native_punctuation_chain.mjs';
import {applyNativeQuoteChain}from'./native_quote_chain.mjs';
import {applyNativeSentenceEnd}from'./native_sentence_end.mjs';
import{isNativeNormalizedHanAttribute}from'./native_normalized_origins.mjs';
const invalid=()=>new Error('默认中文韵律入口无效或未覆盖');
export function projectNativeDefaultProsody(classified,syllables,{normalizedOrigins=false}={}){
  if(!Array.isArray(classified)||!classified.length||classified.length>127||!Array.isArray(syllables)||syllables.length!==classified.length)throw invalid();
  const prefix={kind:3,subtype:-1,skip:1,special:0,attributeType:-1,guardA:0,guardB:0,hasPron:1,state:5,level:7,marker:0,stateLocked:0};
  const initial=[prefix,...classified.map((word,index)=>{
    if(!word||![0,1].includes(word.kind)||!Number.isInteger(word.subtype)||word.subtype<0||word.subtype>8||word.normalSkip!==0||word.sourceSpanNodes!==0||word.groupFirst!==-1||word.scope||(![null,'WhiteListNER'].includes(word.attribute)&&!(normalizedOrigins===true&&word.normalizedOrigin===true&&isNativeNormalizedHanAttribute(word.attribute)))||!Number.isInteger(syllables[index])||syllables[index]<0||syllables[index]>127||word.kind===1&&syllables[index]!==0||word.kind===0&&syllables[index]===0&&word.text!=='.')throw invalid();
    return {kind:word.kind,subtype:word.kind===1?word.subtype:-1,skip:0,special:0,attributeType:word.kind===0?0:-1,guardA:Number(normalizedOrigins===true&&word.normalizedContinues===true),guardB:0,hasPron:Number(syllables[index]>0),state:2,level:0,marker:0,stateLocked:0};
  })];
  const options={tableCount:0,sentenceType:Number(classified.at(-1).kind===1&&classified.at(-1).subtype===6),endMode:0};
  const processed=applyNativePunctuationChain(initial,options);
  const beforeQuote=processed.map((word,index)=>({kind:word.kind,pronNonempty:word.hasPron,syllables:index===0?1:syllables[index-1],state:word.state,level:word.level,marker:word.marker,stateLocked:word.stateLocked,guardB:word.guardB}));
  const quoted=applyNativeQuoteChain(beforeQuote,[],10000);
  const ended=applyNativeSentenceEnd(processed.map((word,index)=>({...word,...quoted[index],pronPointer:word.hasPron,boundary:0,boundaryLocked:0})),0);
  return {beforeQuote,words:ended.slice(1),initial,processed,options};
}
