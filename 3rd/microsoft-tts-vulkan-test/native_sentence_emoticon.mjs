/** 原1b5eb4表情预识别；只查询原实际读取位置的旧版字符类。 */
import {nativeSentenceCharacter} from './native_sentence_character.mjs';
const invalid=()=>new Error('原句子表情识别输入无效或未覆盖');
const fullwidthAlpha=(code)=>code>=0xff21&&code<=0xff3a||code>=0xff41&&code<=0xff5a;
const fullwidthDigit=(code)=>code>=0xff10&&code<=0xff19;
const alpha=(code)=>Number.isInteger(code)&&code>=0&&code<=65535&&(nativeSentenceCharacter(code)&16)!==0;
const digit=(code)=>code>=48&&code<=57;
const alnum=(code)=>Number.isInteger(code)&&code>=0&&code<=65535&&(nativeSentenceCharacter(code)&20)!==0;
const mouthMask=0x10008210500081n;
export const nativeSentenceEmoticonPunctuation=Object.freeze([0x3001,0x3002,0x3008,0x3009,0x300a,0x300b,0x300c,0x300d,0x300e,0x300f,0x3010,0x3011,0xff01,0xff08,0xff09,0xff0c,0xff0e,0xff1a,0xff1b,0xff1f,0x2018,0x2019,0x201c,0x201d,0x2026]);
const punctuation=new Set(nativeSentenceEmoticonPunctuation);
export function isNativeSentenceEmoticonText(text){
  if(typeof text!=='string')return false;
  for(let i=0;i<text.length;i++){const code=text.charCodeAt(i);if(!(code>=1&&code<=127||code>=0x4e00&&code<=0x9fa5||fullwidthAlpha(code)||fullwidthDigit(code)||punctuation.has(code)))return false;}
  return true;
}
export function matchNativeSentenceEmoticon(text,index=0){
  if(typeof text!=='string'||!text.length||text.length>65536||text.includes('\0')||!Number.isInteger(index)||index<0||index>=text.length)throw invalid();
  let remaining=text.length-index,current=text.charCodeAt(index),cursor=index+1;
  if(remaining<3||current!==0x3a){
    if(current===0x3e||current===0x7d){remaining--;if(!remaining)return 0;current=text.charCodeAt(cursor++);}
    if(remaining>2&&current===0x38&&text.charCodeAt(cursor)===0x2f&&digit(text.charCodeAt(cursor+1)))return 0;
    if(current!==0x3a&&current!==0x3b&&current!==0x38&&current!==0x25)return 0;
  }else{
    const next=text.charCodeAt(cursor),third=text.charCodeAt(cursor+1);
    if(next===0x2f&&third===0x2f)return 0;
    if(digit(next)&&digit(third))return 0;
    if(next===0x5c&&alnum(third))return 0;
  }
  let left=remaining-1;if(!left)return 0;
  let mouth=text.charCodeAt(cursor++);
  if(mouth===0x2d||mouth===0x5e){left=remaining-2;if(!left)return 0;mouth=text.charCodeAt(cursor++);}
  const masked=mouth>=0x28&&mouth<=0x5c&&((mouthMask>>BigInt(mouth-0x28))&1n)!==0n;
  if(!masked&&mouth!==0x6f&&mouth!==0x7c&&!((mouth===0x30||mouth===0x29)&&text.charCodeAt(cursor-2)!==0x38))return 0;
  let matched=cursor-index,lookahead=mouth;
  if((mouth===0x28||mouth===0x29)&&--left!==0){lookahead=text.charCodeAt(cursor++);if(lookahead===mouth)matched++;}
  if(alpha(lookahead)&&left!==1&&alnum(text.charCodeAt(cursor)))return 0;
  return matched;
}
