/** 原英文拼读表的受限只读解析；资源只保留内存。 */
import {loadLanguageResource} from './language_resources.mjs';
const TYPE='0af5e4f6b88354478cc9d1f772268bf8',INSTANCE='a3a5b9802aa8204f885e5ca16aa05005';
const invalid=()=>new Error('原英文拼读表无效或未覆盖');
export function parseNativeSpellout(input){
  if(!Buffer.isBuffer(input)||input.length<20||input.length>1024*1024)throw invalid();
  const bytes=Buffer.from(input),count=bytes.readUInt32LE(0),pool=4+count*16;
  if(!count||count>4096||pool>=bytes.length||(bytes.length-pool)%2)throw invalid();
  const strings=new Map(),readString=(offset)=>{
    if(!Number.isInteger(offset)||offset%2||offset>=bytes.length-pool)throw invalid();
    if(strings.has(offset))return strings.get(offset);
    let end=pool+offset;while(end+2<=bytes.length&&bytes.readUInt16LE(end)!==0&&end-(pool+offset)<=768)end+=2;
    if(end+2>bytes.length||end-(pool+offset)>768)throw invalid();
    const codes=[];for(let at=pool+offset;at<end;at+=2)codes.push(bytes.readUInt16LE(at));
    const frozen=Object.freeze(codes);strings.set(offset,frozen);return frozen;
  };
  const entries=new Map();let last=-1;
  for(let index=0;index<count;index++){
    const pos=4+index*16,key=bytes.readUInt32LE(pos),flags=bytes.readUInt16LE(pos+4);
    if(key<=last||flags&~5)throw invalid();last=key;
    readString(bytes.readUInt32LE(pos+8));const phones=readString(bytes.readUInt32LE(pos+12));entries.set(key,phones);
  }
  return Object.freeze({size:entries.size,lookup(letter){
    if(typeof letter!=='string'||!/^[A-Z]$/u.test(letter))throw invalid();const phones=entries.get(letter.charCodeAt(0));
    if(!phones||!phones.length)throw invalid();return [...phones];
  }});
}
export function loadNativeSpellout(directory){
  const bytes=loadLanguageResource(directory,'MSTTSLocEnUS.dat',TYPE,INSTANCE,1024*1024);return bytes?parseNativeSpellout(bytes):null;
}
