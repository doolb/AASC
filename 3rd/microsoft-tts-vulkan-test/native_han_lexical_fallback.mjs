/** 原2132ac普通中文空scope的词典分段回退；独立执行，不调用DLL。 */
import{isNativeNormalizedHanAttribute}from'./native_normalized_origins.mjs';
const invalid=()=>new Error('中文词典分段回退输入无效或未覆盖');
const MISS=0x80048017,BAD=0x80070057;
export function segmentNativeHanPronunciation(text,{query,separator,secondaryBoundary=separator,capacity=384}={}){
  if(typeof text!=='string'||text.length>127||!/^[\u4e00-\u9fa5]*$/u.test(text)||typeof query!=='function'||![separator,secondaryBoundary].every(id=>Number.isInteger(id)&&id>=1&&id<=65535)||!Number.isInteger(capacity)||capacity<0||capacity>4096)throw invalid();
  const ids=[],queries=[];let start=0,status=0,hit=false,covered=0,truncated=false;
  while(start<text.length&&status<0x80000000){
    let end=text.length;
    while(end>start&&status<0x80000000){
      const part=text.slice(start,end),found=query(part);
      if(!found||!Number.isInteger(found.status)||found.status<0||found.status>0xffffffff||found.ids!==null&&(!Array.isArray(found.ids)||found.ids.length>383||found.ids.some(id=>!Number.isInteger(id)||id<1||id>65535)))throw invalid();
      status=found.status===MISS?1:found.status;queries.push({text:part,status,ids:found.ids===null?null:[...found.ids]});
      if(status===1){end--;continue;}
      if(status===0){
        if(!Array.isArray(found.ids))throw invalid();hit=true;covered+=end-start;
        if(capacity===0)status=BAD;
        else if(found.ids.length){
          // 原0df6f0先加边界，再有界追加；满容量沿边界回退并仍返回成功。
          if(ids.length&&ids.length+1>=capacity){truncated=true;break;}
          if(ids.length)ids.push(separator);
          const base=ids.length,remaining=capacity-1-base;
          ids.push(...found.ids.slice(0,remaining));
          if(found.ids.length>remaining){
            truncated=true;let end=capacity-1;
            while(end>base&&ids[end]!==separator&&ids[end]!==secondaryBoundary)end--;
            ids.splice(end);
          }
        }
      }
      break;
    }
    start=Math.max(start+1,end);
  }
  return {status:status>=0x80000000?status:Number(!hit),ids,complete:covered===text.length&&!truncated,truncated,queries};
}
/** 保留原POS空候选证据；词典缺字/异常时禁止静默丢字进入声学。 */
export function createNativeHanLexicalFallback({lexicon,converter}={}){
  if(!lexicon||typeof lexicon.pronunciations!=='function'||!converter||!Array.isArray(converter.entries))throw invalid();
  const separator=converter.entries.find(entry=>entry.name==='-')?.id,secondaryBoundary=converter.entries.find(entry=>entry.name==='&')?.id??separator;
  if(!Number.isInteger(separator))throw invalid();
  return Object.freeze({prepare(words,tagged){
    if(!Array.isArray(words)||!Array.isArray(tagged)||words.length!==tagged.length)throw invalid();
    return tagged.map((entry,index)=>{
      const word=words[index];if(!entry||!word||entry.word!==word.text||entry.tag!==word.tag)throw invalid();
      if(entry.phones!==null&&entry.phones!=='')return entry;
      if(!/^[\u4e00-\u9fa5]+$/u.test(word.text))return entry;
      if(word.language!==2052||word.kind!==0||word.scope||word.normalSkip!==0||word.sourceSpanNodes!==0||word.attribute!==null&&word.attribute!=='WhiteListNER'&&!(word.normalizedOrigin===true&&isNativeNormalizedHanAttribute(word.attribute)))throw invalid();
      const fallback=segmentNativeHanPronunciation(word.text,{separator,secondaryBoundary,query(part){
        const candidates=lexicon.pronunciations(part);if(!Array.isArray(candidates)||candidates.length>512)throw invalid();
        if(!candidates.length)return {status:1,ids:null};
        const phones=candidates[0].phones;if(typeof phones!=='string')throw invalid();
        return {status:0,ids:Array.from({length:phones.length},(_,at)=>phones.charCodeAt(at))};
      }});
      if(fallback.status!==0||!fallback.complete||!fallback.ids.length)throw Object.assign(invalid(),{code:'NATIVE_HAN_FALLBACK_UNCOVERED'});
      return Object.freeze({...entry,initialPhones:entry.phones,phones:String.fromCharCode(...fallback.ids),source:16,fallback:Object.freeze(fallback)});
    });
  }});
}
