/** 检查同次原标记阶段所有时长事件与结束计数。 */
import fs from 'node:fs';
import path from 'node:path';
const invalid=()=>new Error('原静音动作参考无效或不完整');
export function readSilenceActionReference(directory){
  const trace=JSON.parse(fs.readFileSync(path.join(directory,'capture-complete.json'),'utf8')).silenceActionTrace;
  if(!trace||!Number.isInteger(trace.calls)||trace.calls<1||trace.calls>64||trace.saved!==trace.calls||trace.failed!==0)throw invalid();
  return Array.from({length:trace.calls},(_,i)=>{
    const file=path.join(directory,`silence-action-${i+1}.txt`),stat=fs.statSync(file);
    if(!stat.isFile()||stat.size<1||stat.size>1024*1024)throw invalid();
    const text=fs.readFileSync(file,'utf8');if(!text.endsWith('\n'))throw invalid();
    const lines=text.replace(/\r\n/gu,'\n').slice(0,-1).split('\n'),header=/^mode=(natural|repeat|special) status=(-?\d+) count=(\d+)$/u.exec(lines.shift());
    if(!header || Number(header[3])>1024 || Number(header[3])!==lines.length)throw invalid();
    const events=lines.map((line,index)=>{
      const fields=line.split(' ');if(fields.length<20||fields.some((s)=>!/^\d+$/u.test(s)||Number(s)>0xffffffff))throw invalid();
      const [id,explicitDuration,level,overrideFlag,hasAttribute,parent,configNull,count,scalePercent,overrideDuration,result,hasMarker,found,nextKind,nextPron,nextSpecial,beforeDuration,afterPresent,afterSame,afterDuration,...durations]=fields.map(Number);
      if(id!==index||count>64||durations.length!==count||[hasAttribute,configNull,hasMarker,found,nextPron,nextSpecial,afterPresent,afterSame].some((value)=>value>1)||parent>2||(configNull&&count))throw invalid();
      return {word:{explicitDuration,level,overrideFlag,hasAttribute:!!hasAttribute,parent:['none','self','other'][parent]},
        config:configNull?null:{durations,scalePercent,overrideDuration},result,hasMarker:!!hasMarker,
        following:found?[{kind:nextKind,hasPron:!!nextPron,special:!!nextSpecial}]:[],beforeDuration,afterPresent:!!afterPresent,afterSame:!!afterSame,afterDuration};
    });
    return {mode:header[1],status:Number(header[2]),events};
  });
}
