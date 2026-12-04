/** 从原时长事件重建阶段结果，逐词比较观察字段。 */
import path from 'node:path';
import { readReferenceCapture } from './reference_compare.mjs';
import { readSilenceFullReference } from './silence_full_reference.mjs';
import { applyNativeSilenceFull } from './native_silence_full.mjs';
try{
  if(!process.argv[2])throw new Error('请提供隔离参考目录');
  const directory=path.resolve(process.argv[2]);readReferenceCapture(directory,{requireComplete:true});
  const captures=readSilenceFullReference(directory);let words=0,events=0,inserted=0;
  for(const capture of captures){
    if(capture.status<0)throw new Error('原静音词链阶段失败');
    const actual=applyNativeSilenceFull(capture.before,capture.events);words+=capture.before.length;events+=capture.events.length;inserted+=actual.length-capture.before.length;
    if(JSON.stringify(actual)!==JSON.stringify(capture.after))throw new Error('原静音词链字段不一致');
  }
  if(!events)throw new Error('缺少阶段内时长事件');
  console.log(JSON.stringify({calls:captures.length,words,events,inserted,matched:true,scope:'受限最终静音词链；输入包含原时长调用事件'}));
}catch(error){console.error(error.message);process.exitCode=1;}
