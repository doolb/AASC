/** 原普通词内扫描研究；复杂状态显式拒绝，不能猜测缩写/URL词界。 */
import {nativeSentenceCharacter as classify} from './native_sentence_character.mjs';
const uncovered=()=>Object.assign(new Error('原词内扫描状态尚未覆盖'),{code:'NATIVE_SENTENCE_MACHINE_UNCOVERED'});
const dot=code=>code===0x2e||code===0xff0e||code===0x6d4;
const apostrophe=new Set([0x27,0x2018,0x2019,0x2032,0xff07,0xb4,0x60]);
const terminal=new Set([0x589,0x964,0x3002,0xff01,0xff1f,0xff61]);
export function scanNativeSentenceWord(text,start,{mode,special,caseState}){
 if(mode!==0||!special||special.entries.length||special.alternatives?.length)throw uncovered();
 let cursor=start,attribute=0,status=0,type=3,state=0,steps=0,complete=false,fallbackIndex=start;
 const observe=bits=>{
  // 原观察状态优先检查尚未出现的大写；同一码元不能同时写两位。
  if(!caseState.upper&&(bits&1))caseState.upper=1;
  else if(!caseState.lower&&(bits&2))caseState.lower=1;
 };
 while(!complete&&cursor<500){
  if(++steps>text.length*4+16)throw uncovered();
  const code=text.charCodeAt(cursor)||0,bits=classify(code),following=text.charCodeAt(cursor+1);
  if(terminal.has(code)||code>=0xd800&&code<=0xdbff&&following>=0xdc00&&following<=0xdfff)break;
  switch(state){
   case 0:
    if(bits&4){attribute|=2;cursor++;state=60;break;}
    if(bits&16){attribute|=1;observe(bits);}cursor++;state=10;break;
   case 10:
    if(dot(code)||apostrophe.has(code)||code===0x28)throw uncovered();
    if(bits&20||code===0x5f||code===0xad||code===0x2010||code===0x2011){
     if(bits&16){attribute|=1;observe(bits);}if(bits&4)attribute|=2;cursor++;break;
    }
    complete=true;break;
   case 60:
    if(bits&4){cursor++;break;}
    if(dot(code)||code===0x2c||code===0x2d||code===0x3a){if(fallbackIndex===start)fallbackIndex=cursor;cursor++;state=61;break;}
    state=66;break;
   case 61:
    if(bits&4){cursor++;state=60;break;}
    if(dot(code)&&dot(text.charCodeAt(cursor-1))){cursor++;break;}
    cursor--;state=66;break;
   case 66:
    if(bits&16||code===0x5f){if(bits&16){attribute|=1;observe(bits);}cursor++;state=10;break;}
    if(apostrophe.has(code)||code===0x28)throw uncovered();
    if(dot(code)){cursor++;status=1;type=4;}
    complete=true;break;
   default:throw uncovered();
  }
 }
 const flags=Number(cursor>=500);while(cursor>start&&text.charCodeAt(cursor-1)===0x5f)cursor--;
 // 原8ee*仅在词内保存边界尚在最终跨度中时做出口特殊词查询。
 // 本研究路径显式为空资源，查询未命中应保留status1，type仍可为普通词。
 if(fallbackIndex>start&&fallbackIndex<cursor&&type===3)status=1;
 if(cursor===start)throw uncovered();
 return Object.freeze({status,type,start,length:cursor-start,attribute,flags,end:cursor});
}
