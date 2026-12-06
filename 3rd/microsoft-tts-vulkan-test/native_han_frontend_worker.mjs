import{createNativePlainRequestEncoder}from'./native_plain_request_encoder.mjs';
import{loadNativeSentenceLanguage}from'./native_sentence_language.mjs';
import{isNativeMixedContextText}from'./native_mixed_request_text.mjs';
/** 独立上下文前处理线程入口；原始资源和图模型只在本线程内存复用。 */
import {parentPort,workerData} from 'node:worker_threads';
import {loadNativeHanContextEncoder} from './native_han_context_encoder.mjs';
import{loadNativeMixedContextEncoder}from'./native_mixed_context_encoder.mjs';
import {loadNativeEnglishPhraseEncoder}from'./native_english_phrase_encoder.mjs';
import{isNativeNormalizedHanText}from'./native_han_request_text.mjs';
import {isNativeEnglishPhraseText}from'./native_english_request_text.mjs';
if(!parentPort||typeof workerData?.modelDirectory!=='string')throw new Error('中文前处理线程初始化无效');
let encoder=null,english=null,mixed=null,plain=null;
parentPort.on('message',request=>{
  try{
    if(!request||!Number.isSafeInteger(request.id)||typeof request.text!=='string')throw new Error('请求无效');
    if(request.chunks===true){
      mixed??=loadNativeMixedContextEncoder(workerData.modelDirectory);
      plain??=createNativePlainRequestEncoder({language:loadNativeSentenceLanguage(workerData.modelDirectory),encoder:mixed});
      const result=plain.prepare(request.text);parentPort.postMessage({id:request.id,chunks:result.segments.map(segment=>segment.ids),unitSpeed:true});return;
    }
    const kind=isNativeEnglishPhraseText(request.text)?'english':isNativeNormalizedHanText(request.text)?'normalized':isNativeMixedContextText(request.text)?'mixed':'han';
    let result;
    switch(kind){
      case 'english':english??=loadNativeEnglishPhraseEncoder(workerData.modelDirectory);result=english.prepare(request.text);break;
      case 'mixed':mixed??=loadNativeMixedContextEncoder(workerData.modelDirectory);result=mixed.prepare(request.text);break;
      case 'normalized':encoder??=loadNativeHanContextEncoder(workerData.modelDirectory);result=encoder.prepareNormalized(request.text);break;
      default:encoder??=loadNativeHanContextEncoder(workerData.modelDirectory);result=encoder.prepare(request.text);break;
    }
    if(!result.speedRatios.every(value=>value===1))throw new Error('速度输入未覆盖');
    parentPort.postMessage({id:request.id,ids:result.ids,unitSpeed:true});
  }catch{
    // 不向父线程回传底层诊断、资源路径或模型内容。
    parentPort.postMessage({id:request?.id,error:true});
  }
});
