/** 原声学标点有序映射与消费轨迹的严格读取；不参与独立推理。 */
import fs from'node:fs';import path from'node:path';
const invalid=()=>new Error('原声学标点参考不完整或字段无效');
const integer=text=>{if(!/^-?(?:0|[1-9]\d*)$/u.test(text))throw invalid();const value=Number(text);if(!Number.isInteger(value)||value<-2147483648||value>2147483647)throw invalid();return value;};
const decode=hex=>{
 if(hex==='-')return '';if(!/^(?:[0-9a-f]{4}){1,1024}$/u.test(hex))throw invalid();
 let text='';for(let at=0;at<hex.length;at+=4){const code=parseInt(hex.slice(at,at+4),16);if(code===0)throw invalid();text+=String.fromCharCode(code);}return text;
};
const lines=raw=>{if(typeof raw!=='string'||raw.length>1024*1024)throw invalid();const rows=raw.split('\n');if(rows.pop()!=='')throw invalid();return rows;};
export function parseAcousticPunctuationReference(raw){
 const rows=lines(raw),header=/^status=(-?\d+) count=(\d+) priority=(-?\d+)$/u.exec(rows[0]);if(!header)throw invalid();
 const status=integer(header[1]),count=integer(header[2]),priority=integer(header[3]);if(count<0||count>1024||rows.length!==count+3||rows.at(-1)!==`complete=${count}`)throw invalid();
 const pair=/^([0-9a-f]+|-) ([0-9a-f]+|-)$/u.exec(rows[1]);if(!pair)throw invalid();const table=[];
 for(let at=0;at<count;at++){
  const row=/^(\d+) (-?\d+) ([0-9a-f]+|-) ([0-9a-f]+|-)$/u.exec(rows[at+2]);if(!row||row[1]!==String(at))throw invalid();
  table.push({input:decode(row[3]),output:decode(row[4]),priority:integer(row[2])});
 }
 return {status,input:decode(pair[1]),output:decode(pair[2]),priority,table};
}
export function parseAcousticGroupReference(raw){
 const rows=lines(raw),header=/^count=(\d+)$/u.exec(rows[0]);if(!header)throw invalid();const count=integer(header[1]);
 if(count<1||count>1024||rows.length!==count+3||rows.at(-1)!==`complete=${count}`)throw invalid();
 const tail=/^status=(-?\d+) after=(\d+) output=([0-9a-f]+|-)$/u.exec(rows.at(-2));if(!tail)throw invalid();
 const after=integer(tail[2]);if(after<0||after>=count)throw invalid();const words=[];
 for(let at=0;at<count;at++){
  const row=/^(\d+) (\d+) ([0-9a-f]+|-)$/u.exec(rows[at+1]);if(!row||row[1]!==String(at))throw invalid();
  const kind=integer(row[2]);if(kind<0||kind>4)throw invalid();words.push({kind,text:decode(row[3])});
 }
 return {status:integer(tail[1]),after,output:decode(tail[3]),words};
}
function readSeries(directory,manifest,label,prefix,parser,allowEmpty){
 const trace=manifest[label];
 if(!trace||!Number.isInteger(trace.calls)||trace.calls<0||trace.calls>16384||trace.saved!==trace.calls||trace.failed!==0||!allowEmpty&&trace.calls===0)throw invalid();
 const files=fs.readdirSync(directory).filter(name=>name.startsWith(prefix+'-')&&name.endsWith('.txt'));
 if(files.length!==trace.calls)throw invalid();
 return Array.from({length:trace.calls},(_,i)=>{const file=`${prefix}-${i+1}.txt`;if(!files.includes(file))throw invalid();return parser(fs.readFileSync(path.join(directory,file),'utf8'));});
}
export function readAcousticPunctuationReference(directory,{allowEmpty=false}={}){
 const manifest=JSON.parse(fs.readFileSync(path.join(directory,'capture-complete.json'),'utf8'));
 if(manifest.version!==1)throw invalid();
 const mappings=readSeries(directory,manifest,'acousticPunctuationTrace','acoustic-punctuation',parseAcousticPunctuationReference,allowEmpty);
 const groups=readSeries(directory,manifest,'acousticGroupTrace','acoustic-group',parseAcousticGroupReference,allowEmpty);
 if(mappings.length===0&&groups.length!==0||mappings.some(row=>JSON.stringify(row.table)!==JSON.stringify(mappings[0].table)))throw invalid();
 return {mappings,groups};
}

/** 同一映射调用的实际声学名称表；旧缺表记录不能被升级为加载器通过。 */
export function readAcousticPhonesReference(directory){
 const manifest=JSON.parse(fs.readFileSync(path.join(directory,'capture-complete.json'),'utf8')),count=manifest.acousticPunctuationTrace?.calls;
 if(manifest.version!==1||!Number.isInteger(count)||count<1||count>16384||manifest.acousticPunctuationTrace.saved!==count||manifest.acousticPunctuationTrace.failed!==0)throw invalid();
 const files=fs.readdirSync(directory).filter(name=>/^acoustic-phones-.*\.txt$/u.test(name));if(files.length!==count)throw invalid();
 let result=null;
 for(let call=1;call<=count;call++){
  const file=`acoustic-phones-${call}.txt`;if(!files.includes(file))throw invalid();const raw=lines(fs.readFileSync(path.join(directory,file),'utf8')),header=/^count=(\d+)$/u.exec(raw[0]);if(!header)throw invalid();
  const total=integer(header[1]);if(total<1||total>1024||raw.length!==total+2||raw.at(-1)!==`complete=${total}`)throw invalid();const rows=[];
  for(let at=0;at<total;at++){
   const row=/^(\d+) (\d+) ([0-9a-f]+|-)$/u.exec(raw[at+1]);if(!row||row[1]!==String(at))throw invalid();const id=integer(row[2]),name=decode(row[3]);if(id<0||id>=192||!name)throw invalid();rows.push({name,id});
  }
  if(result!==null&&JSON.stringify(rows)!==JSON.stringify(result))throw invalid();result=rows;
 }
 return result;
}
