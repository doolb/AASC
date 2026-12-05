/** 从本机语言容器读取原句子特殊词表；仅在内存使用，不导出资源。 */
import {loadLanguageResource} from './language_resources.mjs';
const TYPE='14b07ae6f6655e4e9c1e2e3a06e9b212',INSTANCE='8087f21dbf143044b0314c275c000bf3';
const invalid=()=>new Error('原句子特殊词资源无效或未覆盖');
const validUtf16=(text)=>{
  for(let i=0;i<text.length;i++){const code=text.charCodeAt(i);if(code>=0xd800&&code<=0xdbff){const low=text.charCodeAt(++i);if(!(low>=0xdc00&&low<=0xdfff))return false;}else if(code>=0xdc00&&code<=0xdfff)return false;}
  return true;
};
export function parseNativeSentenceSpecialResource(bytes){
  if(!Buffer.isBuffer(bytes)||bytes.length<52||bytes.length>1024*1024||bytes.readUInt32LE(0)!==12)throw invalid();
  const counts=Array.from({length:12},(_,i)=>bytes.readUInt32LE(4+i*4));
  if(counts.some((count)=>count>65535))throw invalid();const total=counts.reduce((sum,count)=>sum+count,0),strings=52+total*4;
  if(total>65535||strings>bytes.length||(bytes.length-strings)%2)throw invalid();
  let slot=0;const groups=counts.map((count)=>{
    const words=[];
    for(let i=0;i<count;i++){
      const offset=bytes.readUInt32LE(52+slot++*4);if(offset%2||offset>=bytes.length-strings)throw invalid();
      let end=strings+offset;while(end+2<=bytes.length&&bytes.readUInt16LE(end)!==0&&end-(strings+offset)<=512)end+=2;
      if(end+2>bytes.length||end-(strings+offset)>512)throw invalid();const text=bytes.toString('utf16le',strings+offset,end);
      if(!text.length||!validUtf16(text)||words.length&&words.at(-1)>=text)throw invalid();words.push(text);
    }
    return Object.freeze(words);
  });
  return Object.freeze({groups:Object.freeze(groups),entries:groups[9],alternatives:groups[11]});
}
export function loadNativeSentenceSpecialResource(directory,language='ZhCN'){
  if(language!=='ZhCN')throw invalid();const bytes=loadLanguageResource(directory,'MSTTSLocZhCN.dat',TYPE,INSTANCE);
  return bytes?parseNativeSentenceSpecialResource(bytes):null;
}

/** 对词表UTF-16码元及终止符求摘要，用于隔离参考完整性核验。 */
export function hashNativeSentenceSpecialEntries(entries){
  if(!Array.isArray(entries)||entries.length>65535)throw invalid();
  let hash=14695981039346656037n;
  for(const text of entries){
    if(typeof text!=='string'||!text.length||text.length>256||text.includes('\0')||!validUtf16(text))throw invalid();
    for(let i=0;i<=text.length;i++){const code=i===text.length?0:text.charCodeAt(i);hash=BigInt.asUintN(64,(hash^BigInt(code&255))*1099511628211n);hash=BigInt.asUintN(64,(hash^BigInt(code>>>8))*1099511628211n);}
  }
  return hash.toString(16).padStart(16,'0');
}
