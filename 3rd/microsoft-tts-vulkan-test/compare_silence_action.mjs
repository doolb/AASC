/** 独立重算时长及观察到的静音动作。 */
import path from 'node:path';
import { readReferenceCapture } from './reference_compare.mjs';
import { readSilenceActionReference } from './silence_action_reference.mjs';
import { resolveNativeSilenceDuration } from './native_silence_duration.mjs';
import { selectNativeSilenceAction } from './native_silence_action.mjs';
try {
  if(!process.argv[2])throw new Error('请提供隔离参考目录');
  const directory=path.resolve(process.argv[2]);readReferenceCapture(directory,{requireComplete:true});
  const captures=readSilenceActionReference(directory);const counts={none:0,insert:0,update:0};let changedUpdates=0,blockedSpecial=0;
  for(const capture of captures){
    if(capture.mode!==captures[0].mode)throw new Error('原静音追踪模式不一致');
    if(capture.status<0)throw new Error('原静音阶段失败');
    for(const event of capture.events){
      const duration=resolveNativeSilenceDuration(event.word,event.config);
      if(duration!==event.result)throw new Error('原静音时长不一致');
      const action=selectNativeSilenceAction(duration,event.hasMarker,event.following);counts[action]++;
      if(action==='update' && event.beforeDuration!==event.afterDuration)changedUpdates++;
      if(action==='none' && duration!==0 && !event.hasMarker && event.following[0]?.special)blockedSpecial++;
      const valid=action==='none' ? (event.afterPresent===event.hasMarker && event.afterSame && (!event.hasMarker || event.afterDuration===event.beforeDuration)) :
        action==='update' ? event.afterPresent && event.afterSame && event.afterDuration===duration :
          event.afterPresent && !event.afterSame && event.afterDuration===duration;
      if(!valid)throw new Error(`原静音标记动作不一致：${action}`);
    }
  }
  if(!counts.none&&!counts.insert&&!counts.update)throw new Error('缺少原静音时长事件');
  console.log(JSON.stringify({mode:captures[0].mode,calls:captures.length,...counts,changedUpdates,blockedSpecial,matched:true,scope:'原时长调用后的受限标记动作；不代表完整静音对象或韵律'}));
}catch(error){console.error(error.message);process.exitCode=1;}
