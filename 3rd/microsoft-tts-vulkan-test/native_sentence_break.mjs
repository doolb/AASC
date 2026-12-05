/** 原148680的短文本外层投影；内部扫描结果由调用方提供。 */
import {isNativeSentenceSpace} from './native_sentence_space.mjs';
import {projectNativeSentenceToken} from './native_sentence_token.mjs';
import {matchNativeSentenceSpecial} from './native_sentence_special.mjs';
export function projectNativeSentenceBreak(text,{scannerOffset,flag310,flag314}={}){
  if(typeof text!=='string'||text.length>499||text.includes('\0')||!Number.isInteger(scannerOffset)||scannerOffset<0||
    ![flag310,flag314].every((value)=>Number.isInteger(value)&&value>=0&&value<=0xffffffff))throw new Error('原句子扫描入口无效或未覆盖');
  let leading=0;while(leading<text.length&&isNativeSentenceSpace(text.charCodeAt(leading)))leading++;
  if(scannerOffset>text.length-leading)throw new Error('原句子扫描偏移超出输入');
  let length=leading+scannerOffset;if(length===0&&text.length)length=1;
  return Object.freeze({status:1,length,flag:Number(flag310!==0||flag314!==0)});
}

/** 单个普通词和 EOF 的受限原扫描状态；偏移和标志由独立词元生成。 */
export function projectNativeSingleWordBreak(text,{special}={}){
  const uncovered=()=>Object.assign(new Error('原句子独立扫描分支未覆盖'),{code:'NATIVE_SENTENCE_BREAK_UNCOVERED'});
  if(typeof text!=='string'||!text.length||text.length>499||!special)throw uncovered();
  matchNativeSentenceSpecial('A',special);
  if(special.entries.some((entry)=>text.startsWith(entry)))throw uncovered();
  let word,eof;
  try{word=projectNativeSentenceToken(text,0,{special});eof=projectNativeSentenceToken(text,text.length,{special});}
  catch(error){if(error.code==='NATIVE_SENTENCE_TOKEN_UNCOVERED')throw uncovered();throw error;}
  if(word.type!==3||word.start!==0||word.length!==text.length||word.flags!==0||word.status!==0||word.attribute&0x40||
    eof.type!==17||eof.start!==text.length||eof.length!==0||eof.flags!==0||eof.status!==0)throw uncovered();
  const scannerOffset=word.end,flag310=0,flag314=0;
  return Object.freeze({scannerOffset,flag310,flag314,...projectNativeSentenceBreak(text,{scannerOffset,flag310,flag314})});
}
