import {parseNativeSsml} from './native_ssml_parser.mjs';
import{isNativePlainContextRequest}from'./native_plain_request_text.mjs';
import{isNativeMixedContextText}from'./native_mixed_request_text.mjs';
/** 句内原文本前处理工作线程；有界排队、取消和故障重建，不阻塞HTTP线程。 */
import {Worker} from 'node:worker_threads';
import {isNativeHanContextText,isNativeNormalizedHanText}from'./native_han_request_text.mjs';
import {isNativeEnglishPhraseText}from'./native_english_request_text.mjs';
const failure=(message,status=422)=>Object.assign(new Error(message),{status});
export class NativeHanFrontendClient{
  constructor(modelDirectory,{timeoutMs=20000,maxQueue=32,createWorker=(url,options)=>new Worker(url,options)}={}){
    if(typeof modelDirectory!=='string'||!modelDirectory||!Number.isInteger(timeoutMs)||timeoutMs<1||!Number.isInteger(maxQueue)||maxQueue<1||typeof createWorker!=='function')throw failure('原文本前处理配置无效');
    this.modelDirectory=modelDirectory;this.timeoutMs=timeoutMs;this.maxQueue=maxQueue;this.createWorker=createWorker;
    this.queue=[];this.active=null;this.worker=null;this.sequence=0;this.closed=false;
  }
  prepare(text,options={}){return this.enqueue(text,options,false);}
  prepareChunks(text,options={}){return this.enqueue(text,options,true);}
  prepareSsmlRequest(ssml,options={}){return this.enqueue(ssml,options,true,true,true);}
  prepareSsml(ssml,options={}){return this.enqueue(ssml,options,true,true);}
  enqueue(text,{signal}={},multiple=false,ssml=false,plan=false){
    if(this.closed)return Promise.reject(failure('原文本前处理已关闭',503));
    if(ssml){try{parseNativeSsml(text);}catch{return Promise.reject(failure('SSML 输入无效'));}}
    if(!ssml&&(multiple?!isNativePlainContextRequest(text):!isNativeHanContextText(text)&&!isNativeNormalizedHanText(text)&&!isNativeEnglishPhraseText(text)&&!isNativeMixedContextText(text)))return Promise.reject(failure('句内原文本前处理输入未覆盖'));
    if(signal?.aborted)return Promise.reject(failure('原文本前处理已取消'));
    if(this.queue.length>=this.maxQueue)return Promise.reject(failure('原文本前处理队列已满',503));
    return new Promise((resolve,reject)=>{
      const entry={id:++this.sequence,text,signal,resolve,reject,multiple,ssml,plan,done:false};
      entry.cancel=()=>this.cancel(entry,failure('原文本前处理已取消'));
      entry.timer=setTimeout(()=>this.cancel(entry,failure('原文本前处理超时',503)),this.timeoutMs);
      signal?.addEventListener('abort',entry.cancel,{once:true});this.queue.push(entry);this.pump();
    });
  }
  finish(entry,error,value){
    if(!entry||entry.done)return;entry.done=true;clearTimeout(entry.timer);entry.signal?.removeEventListener('abort',entry.cancel);
    if(error)entry.reject(error);else entry.resolve(value);
  }
  reset(){
    const worker=this.worker;this.worker=null;
    if(worker){try{return Promise.resolve(worker.terminate()).catch(()=>{});}catch{return Promise.resolve();}}
    return Promise.resolve();
  }
  cancel(entry,error){
    if(entry.done)return;
    if(this.active===entry){this.active=null;this.reset();}
    else{const index=this.queue.indexOf(entry);if(index>=0)this.queue.splice(index,1);}
    this.finish(entry,error);this.pump();
  }
  failed(worker){
    if(worker!==this.worker)return;const entry=this.active;this.active=null;this.reset();
    this.finish(entry,failure('原文本前处理线程异常',503));this.pump();
  }
  receive(worker,message){
    if(worker!==this.worker)return;const entry=this.active;
    if(!entry||!message||message.id!==entry.id){this.failed(worker);return;}
    if(message.error===true){this.active=null;this.finish(entry,failure('原原文本前处理暂未覆盖此输入'));worker.unref();this.pump();return;}
    const chunks=entry.multiple?message.chunks:[message.ids];
    if(!Array.isArray(chunks)||!chunks.length||chunks.length>256||chunks.some(ids=>!Array.isArray(ids)||!ids.length||ids.length>4096||ids.some(id=>!Number.isInteger(id)||id<0||id>=192))||chunks.reduce((sum,ids)=>sum+ids.length,0)>16384||message.unitSpeed!==true){this.failed(worker);return;}
    // 新计划接口在跨线程边界验证元数据，旧数组接口仍只消费音素。
    if(entry.plan){
      const silences=message.silences, rates=message.segmentRates;
      if(silences!==undefined&&(!Array.isArray(silences)||silences.length!==chunks.length||silences.some((events,index)=>!Array.isArray(events)||events.length>4096||events.some(event=>!event||!Number.isInteger(event.phoneIndex)||event.phoneIndex<0||event.phoneIndex>=chunks[index].length||typeof event.durationMs!=='number'||!Number.isFinite(event.durationMs)||event.durationMs<0||event.durationMs>120000)))){this.failed(worker);return;}
      if(rates!==undefined&&(!Array.isArray(rates)||rates.length!==chunks.length||rates.some(rate=>typeof rate!=='number'||!Number.isFinite(rate)||rate<0.1||rate>10))){this.failed(worker);return;}
    }
    const value=entry.plan?{chunks:chunks.map(ids=>[...ids]),silences:message.silences??chunks.map(()=>[]),segmentRates:message.segmentRates??chunks.map(()=>1)}:(entry.multiple?chunks.map(ids=>[...ids]):[...chunks[0]]);
    this.active=null;this.finish(entry,null,value);worker.unref();this.pump();
  }
  pump(){
    if(this.closed||this.active||!this.queue.length)return;
    const entry=this.queue.shift();this.active=entry;
    try{
      if(!this.worker){
        // 前端使用标准 ESM，不继承主进程测试器、调试器等仅对进程有效的参数。
        const worker=this.createWorker(new URL('./native_han_frontend_worker.mjs',import.meta.url),{workerData:{modelDirectory:this.modelDirectory},execArgv:[]});
        this.worker=worker;worker.on('message',message=>this.receive(worker,message));worker.on('error',()=>this.failed(worker));worker.on('messageerror',()=>this.failed(worker));worker.on('exit',()=>this.failed(worker));
      }
      this.worker.ref();this.worker.postMessage({id:entry.id,text:entry.text,...(entry.multiple?{chunks:true}:{}),...(entry.ssml?{ssml:true}:{})});
    }catch{const worker=this.worker;if(worker)this.failed(worker);else{this.active=null;this.finish(entry,failure('原文本前处理线程启动失败',503));this.pump();}}
  }
  async close(){
    this.closed=true;const pending=[this.active,...this.queue];this.active=null;this.queue=[];
    for(const entry of pending)this.finish(entry,failure('原文本前处理已关闭',503));await this.reset();
  }
}
