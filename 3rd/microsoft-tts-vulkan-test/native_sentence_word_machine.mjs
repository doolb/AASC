/** 原1b7018的mode0词内状态；额外词表为空必须由调用方核验。 */
import {nativeSentenceCharacter as classify,isNativeSentenceDelimiter,nativeSentenceDashes} from './native_sentence_character.mjs';
import {matchNativeSentenceSpecial} from './native_sentence_special.mjs';
const uncovered=()=>Object.assign(new Error('原词内扫描状态尚未覆盖'),{code:'NATIVE_SENTENCE_MACHINE_UNCOVERED'});
const dot=code=>code===0x2e||code===0xff0e||code===0x6d4;
const apostrophe=new Set([0x27,0x2018,0x2019,0x2032,0xff07,0xb4,0x60]);
const quotes=new Set([0x22,0x27,0x91,0x92,0x93,0x94,0xab,0xbb,0x2018,0x2019,0x201a,0x201b,0x201c,0x201d,0x201e,0x201f,0x2039,0x203a]);
const terminal=new Set([0x589,0x964,0x3002,0xff01,0xff1f,0xff61]),dashes=new Set(nativeSentenceDashes);
const wordChar=code=>!!(classify(code)&20)&&code!==0xe800&&code!==0xe801||code===0xad||code===0x5f;
export function scanNativeSentenceWord(text,start,{mode,special,caseState,abbreviation=null,otherListsAbsent=false}){
 if(mode!==0||!special||!Array.isArray(special.entries)||!Array.isArray(special.alternatives))throw uncovered();
 let cursor=start,groupStart=start,attribute=0,status=0,type=3,state=0,steps=0,complete=false,fallbackIndex=start,lastApostrophe=start,bracketStart=0,specialTried=false;
 const nullAt=text.indexOf('\0',start),limit=nullAt<0?text.length:nullAt;
 const codeAt=index=>index>=0&&index<limit?text.charCodeAt(index):0;
 const observe=bits=>{
  // 原观察状态优先检查尚未出现的大写；同一码元不能同时写两位。
  if(!caseState.upper&&(bits&1))caseState.upper=1;
  else if(!caseState.lower&&(bits&2))caseState.lower=1;
 };
 const remember=()=>{if(fallbackIndex===groupStart)fallbackIndex=cursor;};
 const match=(end,minPrefix)=>{
  if(groupStart>=end||minPrefix>128)return 0;
  return matchNativeSentenceSpecial(text.slice(groupStart,end),{...special,minPrefix});
 };
 const abbreviate=word=>{
  if(!otherListsAbsent||!abbreviation||typeof abbreviation.prepare!=='function')throw uncovered();
  return abbreviation.prepare(word);
 };
 const enterApostrophe=()=>{remember();attribute|=4;lastApostrophe=cursor++;state=40;};
 const finishDot=()=>{
  const result=abbreviate(text.slice(groupStart,cursor));
  if(result.matched){if(result.caps)attribute|=8;type=5;complete=true;return;}
  // 原未命中时可按首次回退位置内的最后连字符重试后缀，仍保留整个词跨度。
  if(groupStart<fallbackIndex){
   let at=fallbackIndex;
   if(!dashes.has(codeAt(at))){at=cursor;do{at--;}while(at>fallbackIndex&&!dashes.has(codeAt(at)));}
   if(dashes.has(codeAt(at))&&abbreviate(text.slice(at+1,cursor)).matched){complete=true;return;}
  }
  cursor--;complete=true;
 };
 while(!complete&&cursor<500){
  if(++steps>text.length*6+32)throw uncovered();
  const code=codeAt(cursor),bits=classify(code),following=codeAt(cursor+1);
  if(terminal.has(code)||code>=0xd800&&code<=0xdbff&&following>=0xdc00&&following<=0xdfff)break;
  // 原只在首个符合条件的标点尝试主特殊词表，撇号/引号有独立分支。
  const punctuation=!(bits&20)&&code!==0x5f&&(isNativeSentenceDelimiter(code)||[0x21,0x27,0x2d,0x2e,0x60].includes(code)||apostrophe.has(code)||dot(code));
  if(punctuation){
   if(!specialTried&&cursor<limit&&!quotes.has(code)){
    specialTried=true;const length=match(limit,cursor-groupStart+1);
    if(length){attribute|=0x41;cursor=groupStart+length;break;}
   }
   if(!apostrophe.has(code)&&!dot(code))remember();
  }
  switch(state){
   case 0:
    if(bits&4){attribute|=2;cursor++;state=60;break;}
    if(bits&16){attribute|=1;observe(bits);}cursor++;state=10;break;
   case 10:
    if(dot(code)){remember();cursor++;state=20;break;}
    if(apostrophe.has(code)){enterApostrophe();break;}
    if(bits&20&&code!==0xe800&&code!==0xe801||code===0x5f||code===0xad||code===0x2010||code===0x2011){
     if(bits&16){attribute|=1;observe(bits);}if(bits&4)attribute|=2;cursor++;break;
    }
    state=code===0x28?70:-1;complete=state<0;break;
   case 20:
    if(bits&20&&code!==0xe800&&code!==0xe801){observe(bits);cursor++;state=30;break;}
    if(code===0x2d){const result=abbreviate(text.slice(groupStart,cursor));if(result.matched){if(result.caps)attribute|=8;fallbackIndex=cursor;}cursor++;state=30;break;}
    if(apostrophe.has(code)){enterApostrophe();break;}
    state=50;break;
   case 30:
    if(dot(code)){cursor++;state=20;break;}
    if(apostrophe.has(code)){
     if(!(attribute&4)){complete=true;break;}lastApostrophe=cursor++;state=40;break;
    }
    if(bits&4){attribute|=2;cursor++;break;}
    if(wordChar(code)){observe(bits);cursor++;break;}
    if(code===0x2d){remember();cursor++;break;}
    state=code===0x28?70:-1;complete=state<0;break;
   case 40:
    if(wordChar(code)){if(bits&16){attribute|=1;observe(bits);}if(bits&4)attribute|=2;cursor++;break;}
    if(code===0x2d){remember();cursor++;break;}
    if(apostrophe.has(code)){if(classify(codeAt(cursor-1))&16){cursor++;break;}complete=true;break;}
    if(dot(code)){
     if(cursor<limit&&wordChar(codeAt(cursor-1))&&wordChar(following)){groupStart=lastApostrophe+1;cursor=groupStart;state=10;break;}
     complete=true;break;
    }
    if([0x27,0x92,0x2019,0x201a,0x203a].includes(codeAt(cursor-1))&&dot(codeAt(cursor-2))){cursor--;state=50;break;}
    state=code===0x28?70:-1;complete=state<0;break;
   case 50:finishDot();break;
   case 60:
    if(bits&4){cursor++;break;}
    if(dot(code)||code===0x2c||code===0x2d||code===0x3a){remember();cursor++;state=61;break;}
    state=66;break;
   case 61:
    if(bits&4){cursor++;state=60;break;}
    if(dot(code)&&dot(codeAt(cursor-1))){cursor++;break;}
    cursor--;state=66;break;
   case 66:
    if(bits&16||code===0x5f){attribute|=1;observe(bits);cursor++;state=10;break;}
    if(apostrophe.has(code)){remember();cursor++;state=40;break;}
    if(dot(code)){cursor++;status=1;type=4;complete=true;break;}
    state=code===0x28?70:-1;complete=state<0;break;
   case 70:
    if(!otherListsAbsent)throw uncovered();cursor++;bracketStart=cursor;state=71;break;
   case 71:
    if(bits&16){observe(bits);cursor++;break;}
    if(code===0x29&&cursor>bracketStart&&special.alternatives.includes(text.slice(bracketStart,cursor)))cursor++;
    else cursor=bracketStart-1;
    complete=true;break;
   default:throw uncovered();
  }
 }
 const flags=Number(cursor>=500);while(cursor>start&&codeAt(cursor-1)===0x5f)cursor--;
 // 子串重启后原出口强制普通词；最终起点始终是调用起点而非子串起点。
 if(groupStart>start)type=3;
 if(type===3){
  if(fallbackIndex>start&&fallbackIndex<cursor){
   let length=0;if(!(attribute&0x40)){
    const span=text.slice(start,cursor);length=span.length<=128?matchNativeSentenceSpecial(span,{...special,minPrefix:span.length}):0;
    if(length)attribute|=0x40;
   }
   status=Number(!length);
  }
  if(attribute&4)status|=2;
 }
 if(cursor<=start)throw uncovered();
 return Object.freeze({status,type,start,length:cursor-start,attribute,flags,end:cursor});
}
