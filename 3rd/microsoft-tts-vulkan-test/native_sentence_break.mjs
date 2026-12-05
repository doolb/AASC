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

/** 普通 ASCII 多词或受限中文双词，独立推进原扫描器的受限路径。 */
export function projectNativePlainWordsBreak(text,{special}={}){
  const uncovered=()=>Object.assign(new Error('原句子独立多词扫描分支未覆盖'),{code:'NATIVE_SENTENCE_BREAK_UNCOVERED'});
  const asciiWords=typeof text==='string'&&/^[A-Za-z0-9]+(?:[ \t]+[A-Za-z0-9]+)+$/u.test(text);
  const hanPair=typeof text==='string'&&/^[\u4e00-\u9fa5][A-Za-z0-9\u4e00-\u9fa5]* [\u4e00-\u9fa5][A-Za-z0-9\u4e00-\u9fa5]*$/u.test(text);
  if(typeof text!=='string'||text.length>499||!special||!(asciiWords||hanPair))throw uncovered();
  matchNativeSentenceSpecial('A',special);let index=0,type=3;
  while(index<text.length){
    if(type===3&&special.entries.some((entry)=>text.slice(index).startsWith(entry)))throw uncovered();
    let token;try{token=projectNativeSentenceToken(text,index,{special});}catch(error){if(error.code==='NATIVE_SENTENCE_TOKEN_UNCOVERED')throw uncovered();throw error;}
    if(token.status!==0||token.type!==type||token.start!==index||token.end<=index||token.flags!==0||(token.attribute&0x40))throw uncovered();
    index=token.end;type=type===3?1:3;
  }
  if(type!==1)throw uncovered();const eof=projectNativeSentenceToken(text,index,{special});
  if(eof.type!==17||eof.start!==index||eof.length!==0||eof.flags!==0||eof.status!==0)throw uncovered();
  const scannerOffset=index,flag310=0,flag314=0;
  return Object.freeze({scannerOffset,flag310,flag314,...projectNativeSentenceBreak(text,{scannerOffset,flag310,flag314})});
}

/** 中文句中终止标点后的受限预读路径，不依赖原扫描结果。 */
export function projectNativeHanTerminalBreak(text,{special}={}){
  const uncovered=()=>Object.assign(new Error('原句子独立终止标点分支未覆盖'),{code:'NATIVE_SENTENCE_BREAK_UNCOVERED'});
  if(typeof text!=='string'||text.length>499||!special||!/^[\u4e00-\u9fa5][A-Za-z0-9\u4e00-\u9fa5]*[。！](?:[A-Za-z0-9\u4e00-\u9fa5]+[。！]?)?$/u.test(text))throw uncovered();
  matchNativeSentenceSpecial('A',special);let first,terminal,next;
  try{first=projectNativeSentenceToken(text,0,{special});terminal=projectNativeSentenceToken(text,first.end,{special});next=projectNativeSentenceToken(text,terminal.end,{special});}
  catch(error){if(error.code==='NATIVE_SENTENCE_TOKEN_UNCOVERED')throw uncovered();throw error;}
  if(first.status!==0||first.type!==3||first.start!==0||first.end<=0||first.flags!==0||(first.attribute&0x40)||
    terminal.status!==0||terminal.type!==19||terminal.start!==first.end||terminal.length!==1||terminal.flags!==0||
    next.status!==0||next.start!==terminal.end||next.flags!==0||
    !(next.type===3&&next.length>0&&!(next.attribute&0x40)&&(next.end===text.length||next.end===text.length-1&&/[。！]/u.test(text[next.end]))||
      next.type===17&&next.length===0&&next.end===text.length))throw uncovered();
  const scannerOffset=terminal.end,flag310=1,flag314=0;
  return Object.freeze({scannerOffset,flag310,flag314,...projectNativeSentenceBreak(text,{scannerOffset,flag310,flag314})});
}
