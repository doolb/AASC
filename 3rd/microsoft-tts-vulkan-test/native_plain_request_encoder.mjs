/** 原plain请求的独立分段与原子编码；原参考仅用于离线比较。 */
import {createNativePlainSentenceProducer} from './native_sentence_producer.mjs';
import {loadNativeSentenceLanguage} from './native_sentence_language.mjs';
import {loadNativeMixedContextEncoder} from './native_mixed_context_encoder.mjs';
import {nativeWorkerSsmlTextOffset} from './native_worker_ssml.mjs';
const invalid=()=>new Error('原plain请求前处理尚未覆盖');
const voice='Microsoft Xiaoxiao (Natural) - Chinese (Simplified, China)';
const MAX_PLAIN_REQUEST_LENGTH=8192;
const MAX_PLAIN_SEGMENTS=256;
const MAX_SEGMENT_PHONEMES=4096;
const MAX_TOTAL_PHONEMES=16384;
/** 段边界仅由独立生产器产生，返回原来源范围供所有下游共同使用。 */
export function splitNativePlainRequest(text,language){
 if(typeof text!=='string'||!text.length||text.length>MAX_PLAIN_REQUEST_LENGTH||text.includes('\0'))throw invalid();
 const producer=createNativePlainSentenceProducer(text,language),segments=[];
 for(let step=0;step<2049;step++){
  const range=producer.next();
  if(range.status===1){if(!segments.length)throw invalid();return Object.freeze(segments);}
  if(range.status!==0||range.end<=range.start&&range.text.length)throw invalid();
  if(range.text.length){
   if(segments.length>=MAX_PLAIN_SEGMENTS)throw invalid();
   segments.push(Object.freeze({text:range.text,start:range.start,end:range.end}));
  }
 }
 throw invalid();
}
export function createNativePlainRequestEncoder({language,encoder}={}){
 if(!language||!encoder||typeof encoder.prepare!=='function')throw invalid();
 return Object.freeze({prepare(text){
  const ranges=splitNativePlainRequest(text,language),segments=[];
  for(const range of ranges){
   // 来源段保留原空白；后端本身决定如何分词，不能trim后伪造起点。
   const result=encoder.prepare(range.text,{sourceBase:nativeWorkerSsmlTextOffset(voice,0)+range.start});
   if(!result||!Array.isArray(result.ids)||!result.ids.length||result.ids.length>MAX_SEGMENT_PHONEMES||result.ids.some(id=>!Number.isInteger(id)||id<0||id>=192)||!Array.isArray(result.speedRatios)||result.speedRatios.length!==result.ids.length||result.speedRatios.some(value=>value!==1))throw invalid();
   segments.push(Object.freeze({...result,...range}));
  }
  if(segments.reduce((sum,segment)=>sum+segment.ids.length,0)>MAX_TOTAL_PHONEMES)throw invalid();
  return Object.freeze({segments:Object.freeze(segments),unitSpeed:true});
 }});
}
export function loadNativePlainRequestEncoder(directory){
 return createNativePlainRequestEncoder({language:loadNativeSentenceLanguage(directory),encoder:loadNativeMixedContextEncoder(directory)});
}
