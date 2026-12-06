/** 原1eb6c4/1e4238的无内嵌注解规范化词来源投影；不读取参考数据。 */
const invalid=()=>new Error('规范化词来源输入无效或未覆盖');
export const isNativeNormalizedHanAttribute=value=>typeof value==='string'&&/^sp:[A-Za-z][A-Za-z0-9_:.-]{0,100}$/u.test(value);
export function projectNativeNormalizedOrigins(result,{sourceTags=null}={}){
  if(!result||!Array.isArray(result.after)||!result.after.length||result.after.length>1024||!Array.isArray(result.prosodyWords)||!Array.isArray(result.chain)||!Array.isArray(result.normalizations))throw invalid();
  if(sourceTags!==null&&(!Array.isArray(sourceTags)||sourceTags.length!==result.after.length||sourceTags.some(tag=>!Number.isInteger(tag)||tag<0||tag>65535)))throw invalid();
  const origins=[];let normalizationIndex=0;
  for(let sourceIndex=0;sourceIndex<result.after.length;sourceIndex++){
    const original=result.after[sourceIndex],word=sourceTags===null?original:{...original,tag:sourceTags[sourceIndex]};
    if(!word||word.kind!==0||!Number.isInteger(word.tag)||word.tag<0||word.tag>65535||typeof word.text!=='string'||!word.text.length||!Number.isInteger(word.start)||word.start<0||word.start>0xffffffff||!Number.isInteger(word.sourceLength)||word.sourceLength<1||typeof word.hasAttribute!=='boolean')throw invalid();
    const append=(text,attribute,tag,normalizedContinues=false,normalizedOrigin=false)=>{
      if(typeof text!=='string'||!text.length||text.length>127||/[\u0000-\u001f\[\]<>]/u.test(text)||origins.length>=1024)throw invalid();
      origins.push({text,attribute,tag,start:word.start,length:word.sourceLength,normalizedOrigin,normalizedContinues});
    };
    if(!word.hasAttribute){append(word.text,null,word.tag);continue;}
    const entities=result.chain.filter(item=>item.type===1&&item.start===word.start&&item.text===word.text),normalization=result.normalizations[normalizationIndex++];
    if(entities.length!==1||typeof entities[0].category!=='string'||!entities[0].category||entities[0].category.length>512||entities[0].category.includes('\0')||!normalization||normalization.text!==word.text||normalization.scope!==entities[0].category||!Array.isArray(normalization.words)||![0,1].includes(normalization.status))throw invalid();
    const attribute=entities[0].category;
    if(normalization.status===1){if(normalization.words.length)throw invalid();append(word.text,attribute,word.tag);continue;}
    if(!normalization.words.length||normalization.words.length>127)throw invalid();
    for(let index=0;index<normalization.words.length;index++)append(normalization.words[index],attribute,normalization.words.length===1?word.tag:65535,index+1<normalization.words.length,true);
  }
  if(normalizationIndex!==result.normalizations.length||JSON.stringify(origins.map(word=>word.text))!==JSON.stringify(result.prosodyWords))throw invalid();
  return origins;
}
