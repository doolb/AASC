/** 校验原类别调用的词链、上下文属性和当前词出口。 */
import fs from 'node:fs';
import path from 'node:path';
const invalid=()=>new Error('原类别上下文参考无效或不完整');
const decode=(hex)=>{
  if(!hex||hex.length%4||hex.length>8188||/[^0-9a-f]/u.test(hex))throw invalid();
  let text='';for(let i=0;i<hex.length;i+=4)text+=String.fromCharCode(parseInt(hex.slice(i,i+4),16));
  if(text.includes('\0'))throw invalid();return text;
};
export function readKindContextReference(directory){
  const trace=JSON.parse(fs.readFileSync(path.join(directory,'capture-complete.json'),'utf8')).kindContextTrace;
  if(!trace||!Number.isInteger(trace.calls)||trace.calls<1||trace.calls>1024||trace.saved!==trace.calls||trace.failed!==0)throw invalid();
  return Array.from({length:trace.calls},(_,index)=>{
    const file=path.join(directory,`kind-context-${index+1}.txt`),stat=fs.statSync(file);if(!stat.isFile()||stat.size<1||stat.size>8*1024*1024)throw invalid();
    const raw=fs.readFileSync(file,'utf8');if(!raw.endsWith('\n'))throw invalid();
    const lines=raw.replace(/\r\n/gu,'\n').slice(0,-1).split('\n'),head=/^current=(\d+) count=(\d+) model_size=(\d+) default_tag=(\d+)$/u.exec(lines.shift());if(!head)throw invalid();
    const [current,count,modelSize,defaultTag]=head.slice(1).map(Number);if(!count||count>1024||current>=count||modelSize<20||modelSize>4*1024*1024||defaultTag>65535||lines.length!==count*2+22)throw invalid();
    const words=lines.splice(0,count).map((line)=>{const m=/^word (\d+) (\d+) (\d+) (\d+) (\d+) (\d+) (-?\d+) (\d+) (\d+) (\d+) (\d+) ([-+0-9a-f]+) ([0-9a-f]+)$/u.exec(line);if(!m)throw invalid();
      const [kind,subtype,language,tag,start,length,groupFirst,secondarySkip,normalSkip,sourceSpanNodes,pronNonempty]=m.slice(1,12).map(Number);if(kind>0xffffffff||subtype>0xffffffff||language>65535||tag>65535||start>0xffffffff||length>0xffffffff||groupFirst < -1||groupFirst>=count||secondarySkip>1||normalSkip>1||sourceSpanNodes>1024||pronNonempty>1)throw invalid();
      const attribute=m[12]==='-'?null:m[12]==='+'?'':decode(m[12]);if(attribute!==null&&attribute.length>512)throw invalid();return {kind,subtype,language,tag,start,length,groupFirst,secondarySkip,normalSkip,sourceSpanNodes,pronNonempty,attribute,text:decode(m[13])};});
    const attributes=Array.from({length:21},(_,i)=>{const m=/^attr (\d+) (-?\d+) (\d+) ([-+0-9a-f]+)$/u.exec(lines.shift());if(!m||Number(m[1])!==i)throw invalid();
      const status=Number(m[2]),type=Number(m[3]),raw=m[4];if(!Number.isSafeInteger(status)||![0,1].includes(type))throw invalid();
      if(status<0){if(raw!=='-')throw invalid();return {status,type,value:null};}
      if(type===0){if(!/^\d+$/u.test(raw)||Number(raw)>0xffffffff)throw invalid();return {status,type,value:Number(raw)};}
      return {status,type,value:raw==='-'?null:raw==='+'?'':decode(raw)};
    });
    const result=/^result (-?\d+) (\d+) (\d+)$/u.exec(lines.shift());if(!result)throw invalid();
    const [status,kind,subtype]=result.slice(1).map(Number);if(!Number.isSafeInteger(status)||kind>0xffffffff||subtype>0xffffffff)throw invalid();
    const after=Array.from({length:count},(_,i)=>{const m=/^after (\d+) (\d+) (\d+)$/u.exec(lines.shift());if(!m||Number(m[1])!==i||Number(m[2])>0xffffffff||Number(m[3])>0xffffffff)throw invalid();return {kind:Number(m[2]),subtype:Number(m[3])};});
    if(lines.length||after[current].kind!==kind||after[current].subtype!==subtype)throw invalid();
    return {current,modelSize,defaultTag,words,attributes,result:{status,kind,subtype},after};
  });
}
