/** 读取同次最终词链及其时长事件的对象索引映射。 */
import fs from 'node:fs';
import path from 'node:path';
import { readSilenceActionReference } from './silence_action_reference.mjs';
const invalid=()=>new Error('原静音词链参考无效或不完整');
function readLines(file){
  const stat=fs.statSync(file);if(!stat.isFile()||stat.size<1||stat.size>4*1024*1024)throw invalid();
  const text=fs.readFileSync(file,'utf8');if(!text.endsWith('\n'))throw invalid();
  return text.replace(/\r\n/gu,'\n').slice(0,-1).split('\n');
}
export function readSilenceFullReference(directory){
  const trace=JSON.parse(fs.readFileSync(path.join(directory,'capture-complete.json'),'utf8')).silenceFullTrace;
  if(!trace||!Number.isInteger(trace.calls)||trace.calls<1||trace.calls>64||trace.saved!==trace.calls||trace.failed!==0)throw invalid();
  const actions=readSilenceActionReference(directory),used=new Set();
  const captures=Array.from({length:trace.calls},(_,index)=>{
    const lines=readLines(path.join(directory,`silence-full-${index+1}.txt`));
    const header=/^status=(-?\d+) before=(\d+) after=(\d+) first=(\d+) last=(\d+)$/u.exec(lines.shift());if(!header)throw invalid();
    const [,status,beforeCount,afterCount,first,last]=header.map(Number);
    if(beforeCount<1||beforeCount>1024||afterCount<1||afterCount>1024||lines.length!==beforeCount+afterCount||first<1||last>actions.length||first>last+1)throw invalid();
    const words=lines.map((line,wordIndex)=>{
      const fields=line.split(' '),isBefore=wordIndex<beforeCount;
      if(fields.length!==(isBefore?21:12))throw invalid();
      const text=fields.pop();if(!/^[0-9a-f]+$/u.test(text)||text.length%4||text.length>2048)throw invalid();
      if(fields.some((field)=>!/^[-]?\d+$/u.test(field)||!Number.isSafeInteger(Number(field))))throw invalid();
      const [id,owner,kind,state,level,duration,linked,skip,pronPointer,language,marker,...extra]=fields.map(Number);
      if(language<0||language>0xffff||![linked,skip,pronPointer].every((value)=>value===0||value===1))throw invalid();
      const result={id,owner,kind,state,level,duration,linked,skip,pronPointer,language,marker,text};
      if(isBefore){
        const [explicitDuration,overrideFlag,hasAttribute,parent,pronNonempty,special,boundary,boundaryLocked,strength]=extra;
        if([hasAttribute,pronNonempty,special].some((value)=>value!==0&&value!==1)||parent<0||parent>2)throw invalid();
        result.input={explicitDuration,overrideFlag,hasAttribute:!!hasAttribute,parent:['none','self','other'][parent],pronNonempty:!!pronNonempty,special:!!special,boundary,boundaryLocked,strength};
      }
      return result;
    });
    const events=[];let config;
    if(first!==last)throw invalid();
    for(let number=first;number<=last;number++){
      if(used.has(number))throw invalid();used.add(number);
      const map=readLines(path.join(directory,`silence-full-map-${number}.txt`));
      const mh=/^final=(\d+) count=(\d+)$/u.exec(map.shift());const action=actions[number-1];
      const configFields=map.shift()?.split(' ');
      if(!configFields||configFields.shift()!=='config'||configFields.length<4||configFields.some((field)=>!/^\d+$/u.test(field)||Number(field)>0xffffffff))throw invalid();
      const [isNull,count,scalePercent,overrideDuration,...durations]=configFields.map(Number);
      if(isNull>1||count>64||durations.length!==count||(isNull&&count))throw invalid();
      config=isNull?null:{durations,scalePercent,overrideDuration};
      if(!mh||Number(mh[1])!==index+1||Number(mh[2])!==map.length||map.length!==action.events.length||action.mode!=='natural'||action.status<0)throw invalid();
      for(let i=0;i<map.length;i++){
        if(!/^-?\d+$/u.test(map[i]))throw invalid();const source=Number(map[i]);
        if(!Number.isInteger(source)||source<0||source>=beforeCount)throw invalid();
        events.push({source,...action.events[i]});
      }
    }
    return {status,before:words.slice(0,beforeCount),after:words.slice(beforeCount),config,events};
  });
  const files=fs.readdirSync(directory).filter((name)=>/^silence-full-map-\d+\.txt$/u.test(name));
  if(files.length!==used.size||files.some((file)=>!used.has(Number(/^silence-full-map-(\d+)\.txt$/u.exec(file)[1]))))throw invalid();
  return captures;
}
