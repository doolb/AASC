import{createNativePlainSentenceProducer}from'./native_sentence_producer.mjs';
import{isNativeHanContextText,isNativeNormalizedHanText}from'./native_han_request_text.mjs';
import{isNativeEnglishPhraseText}from'./native_english_request_text.mjs';
import{isNativeMixedContextText}from'./native_mixed_request_text.mjs';
/** 原plain多段线程的候选准入；实际每段、来源与韵律仍由原编码器严格验收。 */
export function isNativePlainContextRequest(text){
 return typeof text==='string'&&text.length>0&&text.length<=1024&&/[A-Za-z\u4e00-\u9fa50-9\uff10-\uff19]/u.test(text)&&/^[A-Za-z\u4e00-\u9fa50-9\uff10-\uff19 \t\r\n.,，;；:：、/$%+\-.'’"()“”‘…。！？!?]+$/u.test(text);
}

/** 已验证引号/圆括号和点串，不把带单点缩写或连字符专名扩大为普通结构。 */
export function isNativeStructuredPlainSegment(text){
 if(!isNativePlainContextRequest(text)||text.length>127)return false;
 for(let index=0;index<text.length;index++){
  const char=text[index],previous=text[index-1]??'',next=text[index+1]??'';
  if(char==='.'&&index+1<text.length&&previous!=='.'&&next!=='.'&&!(/[0-9０-９]/u.test(previous)&&/[0-9０-９]/u.test(next))&&!/^[\p{P}\s]*$/u.test(text.slice(index+1)))return false;
  if(char==='-'&&/[A-Za-z]/u.test(previous)&&/[A-Za-z]/u.test(next))return false;
 }
 return true;
}
/** 服务仅对所有段均落入已核验语法的请求启用原分段链，避免扩大旧入口行为。 */
export function canPrepareNativePlainRequest(text,language){
 if(!isNativePlainContextRequest(text))return false;
 try{
  const producer=createNativePlainSentenceProducer(text,language);let count=0;
  for(let step=0;step<2049;step++){
   const range=producer.next();if(range.status===1)return count>0;
   if(range.status!==0)return false;if(!range.text.length)continue;
   if(range.text.length>127)return false;const body=range.text.trim();
   if(!isNativeHanContextText(body)&&!isNativeNormalizedHanText(body)&&!isNativeEnglishPhraseText(body)&&!isNativeMixedContextText(body)&&!isNativeStructuredPlainSegment(body))return false;
   count++;
  }
 }catch{return false;}
 return false;
}
