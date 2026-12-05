/** 隔离原映射参考的边界、完整性与人工输入重建；捕获数据只留在本机。 */
import fs from 'node:fs';import path from 'node:path';
const invalid=()=>new Error('原音素映射参考无效或不完整');
const parseCodes=(length,hex)=>{
  if(!Number.isInteger(length)||length<0||length>384||length===0&&hex!=='-'||length>0&&(!/^[0-9a-f]+$/u.test(hex)||hex.length!==length*4))throw invalid();
  const codes=length?Array.from({length},(_,i)=>parseInt(hex.slice(i*4,i*4+4),16)):[];
  if(codes.some((code)=>code===0))throw invalid();return codes;
};
export function pronMapProbeCase(index,first,{cross=false}={}){
  const total=cross?3336:1025;
  if(typeof cross!=='boolean'||!Number.isInteger(index)||index<0||index>=total||!Number.isInteger(first)||first<1||first>255)throw invalid();
  if(index>=3329){const edge=index-3329,count=edge===0?1:[1,2,3,5].includes(edge)?385:edge===4?384:3,capacity=[0,3,4,5].includes(edge)?1:edge===6?2:0;
    const codes=Array(count).fill([0,2,3].includes(edge)?255:1);if(edge===6)codes[1]=255;return {codes,capacity};}
  if(index>=1025){const pair=index-1025;return {codes:[Math.floor(pair/48)+1,pair%48+1],capacity:385};}
  if(index<1020){const code=Math.floor(index/4)+1,variant=index%4;
    return {codes:variant===0?[code]:variant===1?[code,code]:variant===2?[1,code]:[code,1],capacity:[385,2,1,3][variant]};}
  if(index===1020)return {codes:[first],capacity:385};
  if(index===1021||index===1022)return {codes:Array(index===1021?384:385).fill(first),capacity:385};
  return index===1023?{codes:[],capacity:385}:{codes:[first],capacity:0};
}
export function parsePronMapReference(raw){
  if(typeof raw!=='string'||!raw.endsWith('\n')||raw.length>1024*1024)throw invalid();
  const lines=raw.replace(/\r\n/gu,'\n').slice(0,-1).split('\n'),head=/^cases=(1025|3336)$/u.exec(lines[1]||'');
  if(!head)throw invalid();const count=Number(head[1]),cross=count===3336;
  if(lines.length!==count+4||lines.at(-1)!==`end=${count}`)throw invalid();
  const header=/^source (\d+) ([-0-9a-f]+)$/u.exec(lines[0]),tail=/^target (\d+) ([-0-9a-f]+)$/u.exec(lines.at(-2));if(!header||!tail)throw invalid();
  const source=parseCodes(Number(header[1]),header[2]),target=parseCodes(Number(tail[1]),tail[2]);if(!source.length||source.some((code)=>code>255)||!target.length)throw invalid();
  const cases=lines.slice(2,-2).map((line,index)=>{
    const m=/^case (\d+) (\d+) (\d+) ([-0-9a-f]+)$/u.exec(line);if(!m||Number(m[1])!==index)throw invalid();
    const status=Number(m[2]),ids=parseCodes(Number(m[3]),m[4]),input=pronMapProbeCase(index,source[0],{cross});
    if(!Number.isSafeInteger(status)||status>0xffffffff||ids.length>Math.max(0,input.capacity-1))throw invalid();return {status,ids};
  });
  return {source,target,cases,cross};
}
export function readPronMapReference(directory){
  const manifest=JSON.parse(fs.readFileSync(path.join(directory,'capture-complete.json'),'utf8')),trace=manifest.quoteChainTrace,probe=manifest.pronMapTrace;
  if(!trace||!Number.isInteger(trace.calls)||trace.calls<1||trace.saved!==trace.calls||trace.failed!==0||!probe||probe.calls!==1||probe.saved!==1||probe.failed!==0)throw invalid();
  const file=path.join(directory,'pron-map-reference.txt'),stat=fs.statSync(file);if(!stat.isFile()||stat.size<1||stat.size>1024*1024)throw invalid();
  return parsePronMapReference(fs.readFileSync(file,'utf8'));
}
