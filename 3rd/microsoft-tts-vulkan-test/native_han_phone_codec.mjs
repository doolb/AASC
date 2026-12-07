/** 中文源音素到声学音素的共享转换；普通与混语词链使用相同变调。 */
import{thirdToneSandhi,yiBuToneSandhi}from'./chinese_tone.mjs';
const invalid=()=>new Error('中文上下文音素转换无效或未覆盖');
const toneByPitch=new Map([['HH',1],['LH',2],['LL',3],['HL',4],['MM',5]]),pitchByTone=new Map([[1,'HH'],[2,'LH'],[3,'LL'],[4,'HL'],[5,'MM']]);
export function createNativeHanPhoneCodec({converter,phoneTable}={}){
 if(!converter||!Array.isArray(converter.entries)||!(phoneTable instanceof Map))throw invalid();
 const names=new Map();for(const entry of converter.entries){if(!entry||!Number.isInteger(entry.id)||entry.id<1||entry.id>65535||typeof entry.name!=='string'||names.has(entry.id))throw invalid();names.set(entry.id,entry.name);}
 const id=name=>{const code=phoneTable.get(name);if(!Number.isInteger(code)||code<0||code>=192)throw invalid();return code;};
 const delimiter=id('-');
 const parse=(phone,length)=>{
  if(typeof phone!=='string'||!phone.length||phone.length>384||length!==null&&(!Number.isInteger(length)||length<1||length>127))throw invalid();
  const sourceIds=Array.from({length:phone.length},(_,index)=>phone.charCodeAt(index)),syllables=[[]];
  for(const code of sourceIds){const name=names.get(code);if(typeof name!=='string')throw invalid();if(name==='-')syllables.push([]);else syllables.at(-1).push(name);}
  if(!syllables.length||length!==null&&syllables.length!==length||syllables.some(part=>part.length!==3||!/^[A-Z]+$/u.test(part[0])||part.slice(1).some(name=>!/^[A-Z]+_[HML]$/u.test(name))))throw invalid();
  const tones=syllables.map(part=>toneByPitch.get(part[1].at(-1)+part[2].at(-1)));if(tones.some(tone=>tone===undefined))throw invalid();
  return {sourceIds,syllables,tones};
 };
 const encode=(text,part,followingTone=0,primaryNonHan=false,{beforeChars='',afterChars='',scope=''}={})=>{
  if(typeof text!=='string'||!text.length||(!primaryNonHan&&!/^[\u4e00-\u9fa5]+$/u.test(text))||!part||!Array.isArray(part.tones)||!Array.isArray(part.syllables)||!part.syllables.length||(!primaryNonHan&&part.syllables.length!==text.length)||part.tones.length!==part.syllables.length||!Number.isInteger(followingTone)||followingTone<0||followingTone>5)throw invalid();
  const third=thirdToneSandhi(part.tones,[part.tones.length]),toneGroup={lengths:[part.tones.length],before:[...part.tones],after:[...third],status:0};
  let tones=third;
  if(!primaryNonHan){
   if(text==='一'){
    const prefix=typeof beforeChars==='string'?beforeChars.slice(-2):'',suffix=typeof afterChars==='string'?afterChars.slice(0,2):'';
    const spanWords=[...(prefix?[{text:prefix,type:0,language:2052,scope:''}]:[]),{text,type:0,language:2052,scope:typeof scope==='string'?scope:''},...(suffix?[{text:suffix,type:0,language:2052,scope:''}]:[])];
    const spanTones=[...Array(prefix.length).fill(0),...third,...(suffix?[followingTone,...Array(Math.max(0,suffix.length-1)).fill(0)]:[])];
    tones=yiBuToneSandhi(spanWords,spanTones,!suffix?followingTone:0).slice(prefix.length,prefix.length+third.length);
   }else{
    tones=yiBuToneSandhi([{text,type:0,language:2052,scope:typeof scope==='string'?scope:''}],third,0);
   }
  }
  const ids=[];
  for(let syllable=0;syllable<part.syllables.length;syllable++){
   if(syllable)ids.push(delimiter);const labels=part.syllables[syllable],pitch=pitchByTone.get(tones[syllable]);if(!pitch)throw invalid();
   ids.push(id(labels[0].toLowerCase()));for(let position=1;position<3;position++)ids.push(id(labels[position].replace(/_[HML]$/u,`_${pitch[position-1]}`).toLowerCase()));
  }
  return {ids,tones,toneGroup};
 };
 return Object.freeze({parse,encode,encodePrimary:(text,part,followingTone=0)=>encode(text,part,followingTone,true)});
}
