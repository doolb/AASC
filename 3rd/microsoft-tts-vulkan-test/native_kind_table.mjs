/** 原词类别资源的一级键表；仅查找候选，不判断上下文或最终类别。 */
import {loadLanguageResource} from './language_resources.mjs';
const TYPE='9e35a2005fc08241aacc31bef50d04ef',INSTANCE='73504d4d80af404b941702da510d2bdc';
const invalid=()=>new Error('原词类别键表无效或未覆盖');
const compare=(a,b)=>{
  const limit=Math.min(a.length,b.length);
  for(let i=0;i<limit;i++){const diff=a.charCodeAt(i)-b.charCodeAt(i);if(diff)return diff;}
  return a.length-b.length;
};
export function loadNativeKindTable(directory,language='ZhCN'){
  if(!['ZhCN','EnUS'].includes(language))throw invalid();
  const bytes=loadLanguageResource(directory,`MSTTSLoc${language}.dat`,TYPE,INSTANCE,4*1024*1024);
  return bytes?parseNativeKindTable(bytes):null;
}
export function parseNativeKindTable(input){
  if(!Buffer.isBuffer(input)||input.length<20||input.length>4*1024*1024)throw invalid();
  const bytes=Buffer.from(input),size=bytes.readUInt32LE(0),attributes=bytes.readUInt32LE(4),count=bytes.readUInt32LE(8),attributeOffset=bytes.readUInt32LE(12),indexOffset=bytes.readUInt32LE(16);
  if(size!==bytes.length||!attributes||attributes>256||!count||count>65535||attributeOffset<20||attributeOffset+attributes*4>size||indexOffset<20||indexOffset+count*16>size)throw invalid();
  const keys=[];
  for(let i=0;i<count;i++){
    const record=indexOffset+i*16,kind=bytes.readUInt32LE(record),offset=bytes.readUInt32LE(record+4),rules=bytes.readUInt32LE(record+8),ruleOffset=bytes.readUInt32LE(record+12);
    if(kind!==1||offset+2>size||!rules||rules>65535||ruleOffset+rules*16>size)throw invalid();
    const length=bytes.readUInt16LE(offset);if(!length||length>512||offset+2+length*2>size)throw invalid();
    const key=bytes.toString('utf16le',offset+2,offset+2+length*2);
    if(key.includes('\0')||(keys.length&&compare(keys[keys.length-1],key)>=0))throw invalid();
    keys.push(key);
  }
  return Object.freeze({count,byteLength:size,attributeCount:attributes,
    keyAt(index){if(!Number.isInteger(index)||index<0||index>=count)throw invalid();return keys[index];},
    lookup(text){
      if(typeof text!=='string'||text.length>2047||text.includes('\0'))throw invalid();
      let lo=0,hi=count-1;
      while(lo<=hi){const mid=Math.floor((lo+hi)/2),order=compare(text,keys[mid]);if(order===0)return mid;if(order<0)hi=mid-1;else lo=mid+1;}
      return -1;
    }
  });
}
