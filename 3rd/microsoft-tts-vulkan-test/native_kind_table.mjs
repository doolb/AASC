/** 原词类别资源的一级键表；仅查找候选，不判断上下文或最终类别。 */
import {loadLanguageResource} from './language_resources.mjs';
import {applyNativeKindPredicate} from './native_kind_predicate.mjs';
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
export function parseNativeKindTable(input){return parseNativeFcsTable(input,{resultType:0});}
/** 同格式的FCS发音表返回字符串，类别表仍严格限定数字结果。 */
export function parseNativeFcsTable(input,{resultType:expectedType}={}){
  if(![0,1].includes(expectedType))throw invalid();
  if(!Buffer.isBuffer(input)||input.length<20||input.length>4*1024*1024)throw invalid();
  const bytes=Buffer.from(input),size=bytes.readUInt32LE(0),attributeCount=bytes.readUInt32LE(4),count=bytes.readUInt32LE(8),attributeOffset=bytes.readUInt32LE(12),indexOffset=bytes.readUInt32LE(16);
  if(size!==bytes.length||!attributeCount||attributeCount>256||!count||count>65535||attributeOffset<20||attributeOffset+attributeCount*4>size||indexOffset<20||indexOffset+count*16>size)throw invalid();
  const attributes=Array.from({length:attributeCount},(_,index)=>bytes.readUInt32LE(attributeOffset+index*4));
  if(attributes.some((type)=>![0,1].includes(type)))throw invalid();
  const decode=(offset,maximum)=>{
    if(offset+2>size)throw invalid();const length=bytes.readUInt16LE(offset);
    if(length>maximum||offset+2+length*2>size)throw invalid();
    const value=bytes.toString('utf16le',offset+2,offset+2+length*2);if(value.includes('\0'))throw invalid();return value;
  };
  const keys=[],allRules=[];
  for(let i=0;i<count;i++){
    const record=indexOffset+i*16,kind=bytes.readUInt32LE(record),offset=bytes.readUInt32LE(record+4),rules=bytes.readUInt32LE(record+8),ruleOffset=bytes.readUInt32LE(record+12);
    if(kind!==1||offset+2>size||!rules||rules>65535||ruleOffset+rules*16>size)throw invalid();
    const length=bytes.readUInt16LE(offset);if(!length||length>512||offset+2+length*2>size)throw invalid();
    const key=bytes.toString('utf16le',offset+2,offset+2+length*2);
    if(key.includes('\0')||(keys.length&&compare(keys[keys.length-1],key)>=0))throw invalid();
    keys.push(key);const parsed=[];
    for(let j=0;j<rules;j++){
      const at=ruleOffset+j*16,resultType=bytes.readUInt32LE(at),result=bytes.readUInt32LE(at+4),predicates=bytes.readUInt32LE(at+8),predicateOffset=bytes.readUInt32LE(at+12);
      if(resultType!==expectedType||predicates>256||predicateOffset+predicates*16>size)throw invalid();
      const conditions=[];
      for(let k=0;k<predicates;k++){
        const row=predicateOffset+k*16,attribute=bytes.readUInt32LE(row),operator=bytes.readUInt32LE(row+4),type=bytes.readUInt32LE(row+8),raw=bytes.readUInt32LE(row+12);
        if(attribute>=attributes.length||attributes[attribute]!==type||!(type===0?operator>=1&&operator<=5:[6,7,8,9,10,11,12,13,14,15,20,21].includes(operator)))throw invalid();
        conditions.push(Object.freeze({attribute,operator,value:type===0?raw:decode(raw,2047)}));
      }
      parsed.push(Object.freeze({value:resultType===0?result:decode(result,2047),conditions:Object.freeze(conditions)}));
    }
    allRules.push(Object.freeze(parsed));
  }
  return Object.freeze({count,byteLength:size,attributeCount,attributeTypes:Object.freeze(attributes),
    rulesAt(index){if(!Number.isInteger(index)||index<0||index>=count)throw invalid();return allRules[index];},
    findRule(index,provider){
      if(!Number.isInteger(index)||index<0||index>=count||typeof provider!=='function')throw invalid();
      const rules=allRules[index],slots=new Map();
      const get=(attribute)=>{if(!slots.has(attribute))slots.set(attribute,provider(attribute));return slots.get(attribute);};
      for(let i=0;i<rules.length;i++){
        const rule=rules[i];let matches=true;
        for(const condition of rule.conditions)if(!applyNativeKindPredicate(condition.operator,get(condition.attribute),condition.value)){matches=false;break;}
        if(matches)return Object.freeze({index:i,value:rule.value});
      }
      return null;
    },
    keyAt(index){if(!Number.isInteger(index)||index<0||index>=count)throw invalid();return keys[index];},
    lookup(text){
      if(typeof text!=='string'||text.length>2047||text.includes('\0'))throw invalid();
      let lo=0,hi=count-1;
      while(lo<=hi){const mid=Math.floor((lo+hi)/2),order=compare(text,keys[mid]);if(order===0)return mid;if(order<0)hi=mid-1;else lo=mid+1;}
      return -1;
    }
  });
}
