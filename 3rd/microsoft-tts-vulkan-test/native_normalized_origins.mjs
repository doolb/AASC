/** 原1eb6c4/1e4238的无内嵌注解规范化词来源投影；支持剥离 TN 内嵌 [break=Nms] 停顿标记，不读取参考数据。 */
const invalid=()=>new Error('规范化词来源输入无效或未覆盖');
const INLINE_BREAK_RE=/\[break=(\d+)ms\]/gu;
export const isNativeNormalizedHanAttribute=value=>typeof value==='string'&&/^sp:[A-Za-z][A-Za-z0-9_:.-]{0,100}$/u.test(value);
/** 剥离 TN 规范化词中的 [break=<N>ms] 标记，并将停顿时长附加到紧邻前词。 */
export function stripNativeInlineBreaks(rawWords){
  if(!Array.isArray(rawWords)||rawWords.length>127)throw invalid();
  const items=[];
  for(const raw of rawWords){
    if(typeof raw!=='string'||!raw.length||raw.length>256)throw invalid();
    INLINE_BREAK_RE.lastIndex=0;
    let cursor=0,match;
    while((match=INLINE_BREAK_RE.exec(raw))!==null){
      if(match.index>cursor)items.push({text:raw.slice(cursor,match.index),inlineBreakMs:0});
      const ms=Number(match[1]);
      if(!Number.isInteger(ms)||ms<0||ms>60000)throw invalid();
      if(items.length)items.at(-1).inlineBreakMs=ms;
      cursor=match.index+match[0].length;
    }
    if(cursor<raw.length)items.push({text:raw.slice(cursor),inlineBreakMs:0});
  }
  return items;
}
export function projectNativeNormalizedOrigins(result,{sourceTags=null}={}){
  if(!result||!Array.isArray(result.after)||!result.after.length||result.after.length>1024||!Array.isArray(result.prosodyWords)||!Array.isArray(result.chain)||!Array.isArray(result.normalizations))throw invalid();
  if(sourceTags!==null&&(!Array.isArray(sourceTags)||sourceTags.length!==result.after.length||sourceTags.some(tag=>!Number.isInteger(tag)||tag<0||tag>65535)))throw invalid();
  const origins=[];let normalizationIndex=0;
  for(let sourceIndex=0;sourceIndex<result.after.length;sourceIndex++){
    const original=result.after[sourceIndex],word=sourceTags===null?original:{...original,tag:sourceTags[sourceIndex]};
    if(!word||word.kind!==0||!Number.isInteger(word.tag)||word.tag<0||word.tag>65535||typeof word.text!=='string'||!word.text.length||!Number.isInteger(word.start)||word.start<0||word.start>0xffffffff||!Number.isInteger(word.sourceLength)||word.sourceLength<1||typeof word.hasAttribute!=='boolean')throw invalid();
    const append=(text,attribute,tag,normalizedContinues=false,normalizedOrigin=false,inlineBreakMs=0)=>{
      if(typeof text!=='string'||!text.length||text.length>127||/[\u0000-\u001f\[\]<>]/u.test(text)||origins.length>=1024)throw invalid();
      origins.push({text,attribute,tag,start:word.start,length:word.sourceLength,normalizedOrigin,normalizedContinues,...(inlineBreakMs>0?{inlineBreakMs}:{})});
    };
    if(!word.hasAttribute){append(word.text,null,word.tag);continue;}
    const entities=result.chain.filter(item=>item.type===1&&item.start===word.start&&item.text===word.text),normalization=result.normalizations[normalizationIndex++];
    const promotedDefault=entities.length===0&&normalization?.scope==='sp:default'&&normalization.text===word.text;
    if(!promotedDefault&&(entities.length!==1||typeof entities[0].category!=='string'||!entities[0].category||entities[0].category.length>512||entities[0].category.includes('\0')||!normalization||normalization.text!==word.text||normalization.scope!==entities[0].category)||!Array.isArray(normalization.words)||![0,1].includes(normalization.status))throw invalid();
    const attribute=promotedDefault?'sp:default':entities[0].category;
    if(normalization.status===1){if(normalization.words.length)throw invalid();append(word.text,attribute,word.tag);continue;}
    const items=stripNativeInlineBreaks(normalization.words);
    if(!items.length||items.length>127)throw invalid();
    for(let index=0;index<items.length;index++)append(items[index].text,attribute,items.length===1?word.tag:65535,index+1<items.length,true,items[index].inlineBreakMs);
  }
  if(normalizationIndex!==result.normalizations.length||JSON.stringify(origins.map(word=>word.text))!==JSON.stringify(result.prosodyWords))throw invalid();
  return origins;
}
