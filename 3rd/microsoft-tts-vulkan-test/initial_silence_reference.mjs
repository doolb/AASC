/** 校验原初始静音阶段词身份、配置与追踪完整性。 */
import fs from 'node:fs';
import path from 'node:path';
const invalid=()=>new Error('原首静音参考无效或不完整');
export function readInitialSilenceReference(directory){
  const trace=JSON.parse(fs.readFileSync(path.join(directory,'capture-complete.json'),'utf8')).initialSilenceTrace;
  if(!trace||!Number.isInteger(trace.calls)||trace.calls<1||trace.calls>2048||trace.saved!==trace.calls||trace.failed!==0)throw invalid();
  const files=fs.readdirSync(directory).filter(name=>name.startsWith('initial-silence-')&&name.endsWith('.txt'));if(files.length!==trace.calls)throw invalid();
  return Array.from({length:trace.calls},(_,index)=>{
    const file=path.join(directory,`initial-silence-${index+1}.txt`),stat=fs.statSync(file);
    if(!stat.isFile()||stat.size<1||stat.size>4*1024*1024)throw invalid();
    const raw=fs.readFileSync(file,'utf8');if(!raw.endsWith('\n'))throw invalid();
    const lines=raw.replace(/\r\n/gu,'\n').slice(0,-1).split('\n');
    const head=/^status=(-?\d+) mode=(\d+) original7=(\d+) original_start=(\d+) aux=(\d+) ready=(\d+) pending=(\d+) configs=(\d+) start=(\d+) before=(\d+) after=(\d+)$/u.exec(lines.shift());if(!head)throw invalid();
    const [status,mode,original7,originalStart,aux,ready,pending,count,start,beforeCount,afterCount]=head.slice(1).map(Number);
    if(!Number.isSafeInteger(status)||mode>2||original7>0xffffffff||originalStart>0xffffffff||aux>1024||ready>0xffffffff||pending>0xffffffff||count>64||start>0xffffffff||beforeCount<1||beforeCount>1024||afterCount<1||afterCount>1024||lines.length!==beforeCount+afterCount+1)throw invalid();
    const config=/^config((?: \d+)*)$/u.exec(lines.shift());if(!config)throw invalid();
    const values=config[1]?config[1].slice(1).split(' ').map(Number):[];
    if(values.length!==count||count<8||(mode===0&&(values[7]!==original7||start!==originalStart))||(mode===1&&(!original7||values[7]!==0||start!==originalStart))||(mode===2&&(!originalStart||start!==0||!original7||values[7]!==original7))||values.some((value)=>!Number.isInteger(value)||value<0||value>0xffffffff))throw invalid();
    const words=lines.map((line)=>{
      const match=/^(-?\d+) (\d+) (\d+) (\d+) (\d+) (\d+) ([0-9a-f]+)$/u.exec(line);if(!match)throw invalid();
      const [id,kind,skip,pronPointer,language,specialFlag]=match.slice(1,7).map(Number),hex=match[7];
      if(!Number.isInteger(id)||id < -1||id>=beforeCount||kind>0xffffffff||skip>1||pronPointer>1||language>65535||specialFlag>0xffffffff||hex.length%4||hex.length>2048)throw invalid();
      let text='';for(let i=0;i<hex.length;i+=4)text+=String.fromCharCode(parseInt(hex.slice(i,i+4),16));
      if(!text||text.includes('\0'))throw invalid();return {id,kind,skip,pronPointer,language,specialFlag,text};
    });
    const before=words.slice(0,beforeCount),after=words.slice(beforeCount);
    if(before.some((word,i)=>word.id!==i))throw invalid();
    const present=after.filter((word)=>word.id>=0).map((word)=>word.id);
    if(present.length!==beforeCount||present.some((id,i)=>id!==i))throw invalid();
    return {status,mode,original7,originalStart,aux,ready,pending,config:{values,start},before,after};
  });
}

/** 关联结果由隔离进程逐对象验证，文件不包含实际地址。 */
export function readInitialQuoteLink(directory){
  const file=path.join(directory,'initial-quote-link.txt'),stat=fs.statSync(file);
  if(!stat.isFile()||stat.size<1||stat.size>128)throw invalid();
  const match=/^initial=1 quote=1 count=(\d+)\r?\n$/u.exec(fs.readFileSync(file,'utf8'));
  if(!match||Number(match[1])<1||Number(match[1])>1024)throw invalid();
  return Number(match[1]);
}
