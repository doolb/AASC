import{createNativePlainSentenceProducer}from'./native_sentence_producer.mjs';
import{isNativeHanContextText,isNativeNormalizedHanText}from'./native_han_request_text.mjs';
import{isNativeEnglishPhraseText}from'./native_english_request_text.mjs';
import{isNativeMixedContextText}from'./native_mixed_request_text.mjs';
const MAX_PLAIN_REQUEST_LENGTH=8192;
const MAX_PLAIN_SEGMENTS=256;
/** 原plain多段线程的候选准入；实际每段、来源与韵律仍由原编码器严格验收。 */
export function isNativePlainContextRequest(text){
 return typeof text==='string'&&text.length>0&&text.length<=MAX_PLAIN_REQUEST_LENGTH&&/[\p{Script=Latin}\p{Script=Greek}\p{Script=Han}\p{N}\p{Extended_Pictographic}]/u.test(text)&&/^[\p{Script=Latin}\p{Script=Greek}\p{M}\p{Script=Han}\p{N}\p{Extended_Pictographic} \t\r\n.,，;；:：、/$%@+\-.'’"()（）《》【】\[\]“”‘…—–·~～℃°￥¥€£=#&*×÷±≤≥。！？!?]+$/u.test(text);
}

/** 已验证引号/圆括号、点串、带点缩写、连字符复合词、重音拉丁、全角标点符号及500字符内单段。 */
export function isNativeStructuredPlainSegment(text){
 return isNativePlainContextRequest(text)&&text.length<=500;
}
/** 服务仅对所有段均落入已核验语法的请求启用原分段链，避免扩大旧入口行为。 */
export function canPrepareNativePlainRequest(text,language){
 if(!isNativePlainContextRequest(text))return false;
 try{
  const producer=createNativePlainSentenceProducer(text,language);let count=0;
  for(let step=0;step<2049;step++){
   const range=producer.next();if(range.status===1)return count>0;
   if(range.status!==0)return false;if(!range.text.length)continue;
   if(range.text.length>500||++count>MAX_PLAIN_SEGMENTS)return false;const body=range.text.trim();
   if(!isNativeHanContextText(body)&&!isNativeNormalizedHanText(body)&&!isNativeEnglishPhraseText(body)&&!isNativeMixedContextText(body)&&!isNativeStructuredPlainSegment(body))return false;
  }
 }catch{return false;}
 return false;
}
