/** 与授权数据无关的停顿时长人工组合。 */
const values=[[0,1,0xffffffff],[0,1,2,4,5],[0,1,3,5],[false,true],['none','self','other'],[0,1,2],[0,50,100,150,0xffffffff],[0,23,0xffffffff],[false,true]];
const durations=[0,100,250,0x7fffffff,0xffffffff];
export const SILENCE_DURATION_CASES=values.reduce((total,group)=>total*group.length,1);
export function silenceDurationSample(index){
  if(!Number.isInteger(index)||index<0||index>=SILENCE_DURATION_CASES)throw new Error('停顿时长样本编号无效');
  const result=values.map((group)=>{const value=group[index%group.length];index=Math.floor(index/group.length);return value;});
  const [explicitDuration,level,count,hasAttribute,parent,overrideFlag,scalePercent,overrideDuration,configNull]=result;
  return {word:{explicitDuration,level,hasAttribute,parent,overrideFlag},
    config:configNull?null:{durations:durations.slice(0,count),scalePercent,overrideDuration}};
}
