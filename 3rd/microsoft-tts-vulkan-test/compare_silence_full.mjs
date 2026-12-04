/** 从原时长事件重建阶段结果，逐词比较观察字段。 */
import path from 'node:path';
import { readReferenceCapture } from './reference_compare.mjs';
import { readSilenceFullReference } from './silence_full_reference.mjs';
import { applyNativeSilenceFull } from './native_silence_full.mjs';
import { buildNativeSilenceEvents } from './native_silence_events.mjs';
try{
  if(!process.argv[2])throw new Error('请提供隔离参考目录');
  const directory=path.resolve(process.argv[2]);readReferenceCapture(directory,{requireComplete:true});
  const captures=readSilenceFullReference(directory);let words=0,events=0,inserted=0;
  for(const capture of captures){
    if(capture.status<0)throw new Error('原静音词链阶段失败');
    const independent=buildNativeSilenceEvents(capture.before,capture.config);
    const observed=capture.events.map(({source,word,config,result,hasMarker,following})=>({source,word,config,result,hasMarker,following}));
    if(JSON.stringify(independent)!==JSON.stringify(observed))throw new Error('原时长事件与独立输入不一致，当前上下文未覆盖');
    const actual=applyNativeSilenceFull(capture.before,independent);words+=capture.before.length;events+=independent.length;inserted+=actual.length-capture.before.length;
    if(JSON.stringify(actual)!==JSON.stringify(capture.after))throw new Error('原静音词链字段不一致');
  }
  if(!events)throw new Error('缺少阶段内时长事件');
  console.log(JSON.stringify({calls:captures.length,words,events,inserted,matched:true,scope:'阶段入口字段与配置生成事件；不代表完整上游韵律'}));
}catch(error){console.error(error.message);process.exitCode=1;}
