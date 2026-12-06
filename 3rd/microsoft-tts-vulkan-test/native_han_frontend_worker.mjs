/** 独立上下文前处理线程入口；原始资源和图模型只在本线程内存复用。 */
import {parentPort,workerData} from 'node:worker_threads';
import {loadNativeHanContextEncoder} from './native_han_context_encoder.mjs';
import {loadNativeEnglishPhraseEncoder}from'./native_english_phrase_encoder.mjs';
import{isNativeNormalizedHanText}from'./native_han_request_text.mjs';
import {isNativeEnglishPhraseText}from'./native_english_request_text.mjs';
if(!parentPort||typeof workerData?.modelDirectory!=='string')throw new Error('中文前处理线程初始化无效');
let encoder=null,english=null;
parentPort.on('message',request=>{
  try{
    if(!request||!Number.isSafeInteger(request.id)||typeof request.text!=='string')throw new Error('请求无效');
    const useEnglish=isNativeEnglishPhraseText(request.text);
    if(useEnglish)english??=loadNativeEnglishPhraseEncoder(workerData.modelDirectory);
    else encoder??=loadNativeHanContextEncoder(workerData.modelDirectory);
    const result=useEnglish?english.prepare(request.text):isNativeNormalizedHanText(request.text)?encoder.prepareNormalized(request.text):encoder.prepare(request.text);
    if(!result.speedRatios.every(value=>value===1))throw new Error('速度输入未覆盖');
    parentPort.postMessage({id:request.id,ids:result.ids,unitSpeed:true});
  }catch{
    // 不向父线程回传底层诊断、资源路径或模型内容。
    parentPort.postMessage({id:request?.id,error:true});
  }
});
