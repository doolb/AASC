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
    const words=lines.map((line)=>{
      const match=/^(-?\d+) (-?\d+) (\d+) (\d+) (\d+) (\d+) ([01]) ([01]) ([01]) (\d+) ([0-9a-f]+)$/u.exec(line);if(!match||match[11].length%4||match[11].length>2048)throw invalid();
      const [id,owner,kind,state,level,duration,linked,skip,pronPointer,language]=match.slice(1,11).map(Number);
      if([id,owner,kind,state,level,duration].some((value)=>!Number.isSafeInteger(value)))throw invalid();
      if(language>0xffff)throw invalid();
      return {id,owner,kind,state,level,duration,linked,skip,pronPointer,language,text:match[11]};
    });
    const events=[];
    for(let number=first;number<=last;number++){
      if(used.has(number))throw invalid();used.add(number);
      const map=readLines(path.join(directory,`silence-full-map-${number}.txt`));
      const mh=/^final=(\d+) count=(\d+)$/u.exec(map.shift());const action=actions[number-1];
      if(!mh||Number(mh[1])!==index+1||Number(mh[2])!==map.length||map.length!==action.events.length||action.mode!=='natural'||action.status<0)throw invalid();
      for(let i=0;i<map.length;i++){
        if(!/^-?\d+$/u.test(map[i]))throw invalid();const source=Number(map[i]);
        if(!Number.isInteger(source)||source<0||source>=beforeCount)throw invalid();
        events.push({source,...action.events[i]});
      }
    }
    return {status,before:words.slice(0,beforeCount),after:words.slice(beforeCount),events};
  });
  const files=fs.readdirSync(directory).filter((name)=>/^silence-full-map-\d+\.txt$/u.test(name));
  if(files.length!==used.size||files.some((file)=>!used.has(Number(/^silence-full-map-(\d+)\.txt$/u.exec(file)[1]))))throw invalid();
  return captures;
}
