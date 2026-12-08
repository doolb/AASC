import {createNativeSsmlRequestEncoder} from './native_ssml_request_encoder.mjs';
import{createNativePlainRequestEncoder}from'./native_plain_request_encoder.mjs';
import{loadNativeSentenceLanguage}from'./native_sentence_language.mjs';
/** 独立上下文前处理线程入口；单段与plain多段统一复用单一混语/原生前处理实例。 */
import {parentPort,workerData} from 'node:worker_threads';
import{loadNativeMixedContextEncoder}from'./native_mixed_context_encoder.mjs';
if(!parentPort||typeof workerData?.modelDirectory!=='string')throw new Error('中文前处理线程初始化无效');
let mixed=null,plain=null,ssml=null,language=null;
parentPort.on('message',request=>{
  try{
    if(!request||!Number.isSafeInteger(request.id)||typeof request.text!=='string')throw new Error('请求无效');
    mixed??=loadNativeMixedContextEncoder(workerData.modelDirectory);
    if(request.ssml===true){
      ssml??=createNativeSsmlRequestEncoder({language:language??=loadNativeSentenceLanguage(workerData.modelDirectory),encoder:mixed});
      const result=ssml.prepare(request.text);parentPort.postMessage({id:request.id,chunks:result.segments.map(segment=>segment.ids),silences:result.segments.map(segment=>segment.silences),segmentRates:result.segments.map(segment=>segment.rateRatio),unitSpeed:true});return;
    }
    if(request.chunks===true){
      plain??=createNativePlainRequestEncoder({language:language??=loadNativeSentenceLanguage(workerData.modelDirectory),encoder:mixed});
      const result=plain.prepare(request.text);parentPort.postMessage({id:request.id,chunks:result.segments.map(segment=>segment.ids),unitSpeed:true});return;
    }
    const result=mixed.prepare(request.text);
    if(!result.speedRatios.every(value=>value===1))throw new Error('速度输入未覆盖');
    parentPort.postMessage({id:request.id,ids:result.ids,unitSpeed:true});
  }catch{
    // 不向父线程回传底层诊断、资源路径或模型内容。
    parentPort.postMessage({id:request?.id,error:true});
  }
});
