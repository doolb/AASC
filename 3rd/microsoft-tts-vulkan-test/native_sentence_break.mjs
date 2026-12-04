/** 原148680的短文本外层投影；内部扫描结果由调用方提供。 */
import {isNativeSentenceSpace} from './native_sentence_space.mjs';
export function projectNativeSentenceBreak(text,{scannerOffset,flag310,flag314}={}){
  if(typeof text!=='string'||text.length>499||text.includes('\0')||!Number.isInteger(scannerOffset)||scannerOffset<0||
    ![flag310,flag314].every((value)=>Number.isInteger(value)&&value>=0&&value<=0xffffffff))throw new Error('原句子扫描入口无效或未覆盖');
  let leading=0;while(leading<text.length&&isNativeSentenceSpace(text.charCodeAt(leading)))leading++;
  if(scannerOffset>text.length-leading)throw new Error('原句子扫描偏移超出输入');
  let length=leading+scannerOffset;if(length===0&&text.length)length=1;
  return Object.freeze({status:1,length,flag:Number(flag310!==0||flag314!==0)});
}
