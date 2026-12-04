/** 原停顿时长选择，使用Windows路径观察到的uint32运算。 */
const invalid=()=>new Error('原停顿时长输入无效或未覆盖');
const uint=(value)=>Number.isInteger(value) && value>=0 && value<=0xffffffff;
export function resolveNativeSilenceDuration(word,config){
  if(!word || !uint(word.explicitDuration) || !uint(word.level) || typeof word.hasAttribute!=='boolean' ||
      !['none','self','other'].includes(word.parent) || !uint(word.overrideFlag))throw invalid();
  if(config!==null && (!config || !Array.isArray(config.durations) || config.durations.length>64 ||
      config.durations.some((value)=>!uint(value)) || !uint(config.scalePercent) || !uint(config.overrideDuration)))throw invalid();
  if(word.explicitDuration!==0)return word.explicitDuration;
  if(config===null || word.level>=config.durations.length)return 0;
  let duration=config.durations[word.level];
  if(word.hasAttribute && word.parent==='other')duration=Math.floor((Math.imul(duration,config.scalePercent)>>>0)/100);
  if(word.overrideFlag===1 && duration!==0)duration=config.overrideDuration;
  return duration;
}
