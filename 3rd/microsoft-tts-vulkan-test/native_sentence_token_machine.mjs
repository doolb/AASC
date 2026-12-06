/** 原1b7018词元状态机的独立研究入口；未覆盖词内状态不回退成另一个词界。 */
import {nativeSentenceCharacter as classify,isNativeSentenceSymbol,nativeSentenceTerminals,nativeSentenceOperators,nativeSentenceShapes,nativeSentenceCurrencies,nativeSentenceDashes} from './native_sentence_character.mjs';
import {isNativeSentenceSpace} from './native_sentence_space.mjs';
import {matchNativeSentenceEmoticon} from './native_sentence_emoticon.mjs';
import {matchNativeSentenceSpecial} from './native_sentence_special.mjs';
import {scanNativeSentenceWord} from './native_sentence_word_machine.mjs';
const invalid=()=>new Error('原词元状态机输入无效');
const uncovered=()=>Object.assign(new Error('原词元状态机分支未覆盖'),{code:'NATIVE_SENTENCE_MACHINE_UNCOVERED'});
const questions=new Set([0x21,0x3f,0x1c3,0x37e,0x55c,0x55e,0x61f,0x203c,0x2762,0xfe56,0xfe57]);
const terminal=new Set(nativeSentenceTerminals),newline=new Set([0x0a,0x0b,0x0d,0x8d]);
const apostrophe=new Set([0x27,0x2018,0x2019,0x2032,0xff07,0xb4,0x60]);
const quotes=new Set([0x22,0x27,0x91,0x92,0x93,0x94,0xab,0xbb,0x2018,0x2019,0x201a,0x201b,0x201c,0x201d,0x201e,0x201f,0x2039,0x203a]);
const opens=new Set([0x28,0x5b,0x7b,0x2018,0x201c,0x3008,0x300a,0x300c,0x300e,0x3010,0xff08,0xff3b,0xff5b,0xff62]);
const closes=new Set([0x29,0x5d,0x7d,0x2019,0x201d,0x3009,0x300b,0x300d,0x300f,0x3011,0xff09,0xff3d,0xff5d,0xff63]);
const ordinary=new Map([
 ...[0x2c,0x2f,0x3a,0x3b].map(code=>[code,14]),...nativeSentenceOperators.map(code=>[code,29]),
 ...nativeSentenceShapes.map(code=>[code,28]),...nativeSentenceCurrencies.map(code=>[code,30]),
 ...nativeSentenceDashes.map(code=>[code,32]),[0xa1,26],[0xbf,26]
]);
export const nativeSentenceDot=code=>code===0x2e||code===0xff0e||code===0x6d4;
const token=(start,length,type,attribute=0,end=start+length,flags=0,status=0)=>Object.freeze({status,type,start,length,attribute,flags,end});
/** 原1b917e四状态点串扫描，fallbackEnd与预读位置必须分开。 */
function scanDots(text,start){
 let cursor=start+1,fallbackEnd=cursor,state=1;
 for(let steps=0;steps<=text.length*2+8;steps++){
  const code=text.charCodeAt(cursor)||0,space=(classify(code)&8)!==0;
  switch(state){
   case 1:
    if(space){cursor++;state=3;continue;}
    if(nativeSentenceDot(code)){cursor++;state=2;continue;}break;
   case 2:
    if(cursor-start>=3){fallbackEnd=cursor;break;}
    if(nativeSentenceDot(code)){cursor++;continue;}
    fallbackEnd=cursor;break;
   case 3:
    if(nativeSentenceDot(code)){cursor++;state=4;continue;}break;
   case 4:{
    const half=(cursor-start)>>>1;
    if(half===2||half===4||half===6){fallbackEnd=cursor;if(half===6)break;}
    if(space){cursor++;state=3;continue;}break;
   }
   default:throw invalid();
  }
  const length=fallbackEnd-start;return token(start,length,length<=2?12:length===3?8:9);
 }
 throw invalid();
}
export function projectNativeSentenceTokenMachine(text,index,{mode=0,special=null,groupBrackets=false,caseState={upper:0,lower:0},abbreviation=null,otherListsAbsent=false}={}){
 if(typeof text!=='string'||text.length>65536||!Number.isInteger(index)||index<0||index>text.length||!Number.isInteger(mode)||mode<0||mode>15||typeof groupBrackets!=='boolean'||!caseState||![caseState.upper,caseState.lower].every(value=>value===0||value===1))throw invalid();
 if(index===text.length)return token(index,0,17);
 const code=text.charCodeAt(index);
 if(code===0)return token(index,1,15,0,index);
 if(index>=500)return token(index,0,15,0,index,1);
 const low=text.charCodeAt(index+1);
 if(code>=0xd800&&code<=0xdbff&&low>=0xdc00&&low<=0xdfff)return token(index,2,3);
 if(newline.has(code)){
  const paired=code===13&&(low===10||low===0x8d)||(code===10||code===0x8d)&&low===13;
  return token(index,paired?2:1,16);
 }
 // 原预识别函数只看当前位置及少量后文；NUL之后不参与任何字符串查询。
 const nullAt=text.indexOf('\0',index),suffix=text.slice(index,nullAt<0?text.length:nullAt);
 const emoticon=suffix.length?matchNativeSentenceEmoticon(suffix):0;
 if(emoticon)return token(index,emoticon,18);
 const bits=classify(code),alnum=(bits&20)!==0,space=(bits&8)!==0;
 const match=(suffix,minPrefix=1)=>{if(!special)throw uncovered();return matchNativeSentenceSpecial(suffix,{...special,minPrefix});};
 if(!alnum&&!space&&!quotes.has(code)&&text.length-index>1){
  const previous=index?text.charCodeAt(index-1):0,skip=!!(mode&8)&&(previous===0x5f||(classify(previous)&20)!==0);
  if(!skip){const length=match(suffix);if(length)return token(index,length,3,0x41);}
 }
 if(code===0x2026)return token(index,1,8);
 if(questions.has(code))return token(index,1,12);
 if(terminal.has(code))return token(index,1,19);
 if(isNativeSentenceSpace(code)){
  let end=index+1;while(end<text.length&&!newline.has(text.charCodeAt(end))&&isNativeSentenceSpace(text.charCodeAt(end)))end++;
  return token(index,end-index,1);
 }
 if(code===0xe800||code===0xe801){let end=index+1;while(end<text.length&&(text.charCodeAt(end)===0xe800||text.charCodeAt(end)===0xe801))end++;return token(index,end-index,2);}
 if(groupBrackets&&(opens.has(code)||closes.has(code)))return token(index,1,opens.has(code)?10:11,quotes.has(code)?32:16);
 if(apostrophe.has(code)){
  const length=mode===0?match(suffix):0;return token(index,length||1,quotes.has(code)?13:31,length?0x45:4);
 }
 if(quotes.has(code))return token(index,1,13);
 if(nativeSentenceDot(code))return scanDots(text,index);
 if(ordinary.has(code))return token(index,1,ordinary.get(code));
 if(isNativeSentenceSymbol(code))return token(index,1,27,code===0xa7?128:0);
 if(alnum)return scanNativeSentenceWord(text,index,{mode,special,caseState,abbreviation,otherListsAbsent});
 return token(index,1,[0x2024,0x2025,0x203d].includes(code)?12:15);
}
