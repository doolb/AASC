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
  const entries=new Map(),classifications=new Map();let last=-1;
  for(let index=0;index<count;index++){
    const pos=4+index*16,key=bytes.readUInt32LE(pos),flags=bytes.readUInt16LE(pos+4);
    if(key<=last||flags&~5)throw invalid();last=key;
    readString(bytes.readUInt32LE(pos+8));const phones=readString(bytes.readUInt32LE(pos+12));entries.set(key,phones);classifications.set(key,flags);
  }
  const firstEmptyCode=[...entries].find(([code,phones])=>code>0&&code<=65535&&phones.length===0)?.[0]??null;
  return Object.freeze({size:entries.size,firstEmptyCode,hasCode(code){
    if(!Number.isInteger(code)||code<0||code>65535)throw invalid();return entries.has(code);
  },lookupCode(code){
    if(!Number.isInteger(code)||code<0||code>65535)throw invalid();return [...(entries.get(code)||[])];
  },flagsCode(code){
    if(!Number.isInteger(code)||code<0||code>65535||!classifications.has(code))throw invalid();return classifications.get(code);
  },lookup(letter){
    if(typeof letter!=='string'||!/^[A-Za-z]$/u.test(letter))throw invalid();const phones=entries.get(letter.charCodeAt(0));
    if(!phones||!phones.length)throw invalid();return [...phones];
  }});
}

/** 原 199840 在较长 ASCII 大写词上的受限类别决策。 */
export function createNativeSpelloutDecision(spell){
  if(!spell||typeof spell.flagsCode!=='function')throw invalid();
  return Object.freeze({shouldSpell(text){
    if(typeof text!=='string'||text.length<5||text.length>127||!/^[A-Z]+$/u.test(text))throw invalid();
    let vowel=false,consonant=false;
    for(const character of text){const flags=spell.flagsCode(character.charCodeAt(0));if(flags&4)consonant=true;else if(flags&1)vowel=true;}
    return !(vowel&&consonant);
  }});
}
export function loadNativeSpellout(directory){
  const bytes=loadLanguageResource(directory,'MSTTSLocEnUS.dat',TYPE,INSTANCE,1024*1024);return bytes?parseNativeSpellout(bytes):null;
}

/** 原 199ae0 的受限有界输入和输出语义；不调用 Wine。 */
export function createNativeSpelloutConverter(spell,separator){
  if(!spell||typeof spell.lookupCode!=='function'||typeof spell.hasCode!=='function'||!Number.isInteger(separator)||separator<1||separator>65535)throw invalid();
  return Object.freeze({convert(text,capacity=385){
    if(typeof text!=='string'||text.length>65536||!Number.isInteger(capacity)||capacity<0||capacity>385)throw invalid();
    const ids=[];
    for(let i=0;i<text.length;i++){
      const code=text.charCodeAt(i);if(code===0)break;if(!spell.hasCode(code))continue;const phones=spell.lookupCode(code);
      if(!Array.isArray(phones)||phones.some((value)=>!Number.isInteger(value)||value<1||value>65535))throw invalid();
      if(capacity===0)return {status:0x80070057,ids};if(!phones.length)continue;
      if(ids.length){if(ids.length>=capacity-1)break;ids.push(separator);}
      if(ids.length+phones.length>=capacity)break;ids.push(...phones);
    }
    return {status:0,ids};
  }});
}
