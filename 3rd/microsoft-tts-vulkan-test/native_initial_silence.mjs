/** 原0fb704的受限首静音位置投影；词对象入口字段由调用方提供。 */
const invalid=()=>new Error('原首静音入口无效或未覆盖');
export function selectNativeInitialSilence(words,config,auxiliaryCount,{ready,pending}={}) {
  if(!Array.isArray(words)||!words.length||words.length>1024||auxiliaryCount!==0||ready!==0||pending!==0||!config||
      !Number.isInteger(config.start)||config.start<0||config.start>0xffffffff||!Array.isArray(config.values)||config.values.length<8||config.values.length>64||
      config.values.some((value)=>!Number.isInteger(value)||value<0||value>0xffffffff))throw invalid();
  for(const word of words)if(!word||![0,1].includes(word.kind)||typeof word.text!=='string'||!word.text.length||word.text.length>512||word.text.includes('\0')||
      ![0,1].includes(word.skip)||![0,1].includes(word.pronPointer)||!Number.isInteger(word.language)||word.language<0||word.language>65535||![0,1].includes(word.specialFlag))throw invalid();
  if(config.values[7]===0)return null;
  const index=words.findIndex((word)=>word.skip===0&&word.pronPointer===1&&word.language!==0);
  if(index>=0&&words[index].specialFlag===1&&config.start===0)throw invalid();
  return index<0?null:index;
}
