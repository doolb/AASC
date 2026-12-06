/** 原1bb7f8/1bbc34及1bbf28的终止标点、引号、下一词预读。 */
import {sentenceSpaceType,sentenceWordType,sentenceSingleQuote,sentenceDoubleQuote} from './native_sentence_scan_state.mjs';
export function scanNativeSentenceTerminal(s){
 s.flag310=1;let state=0;
 for(let steps=0;steps<4096;steps++){
  if(s.stopped())return -7;if(s.kind===19)return -6;
  const kind=s.kind;
  switch(state){
   case 0:
    if(sentenceSpaceType(kind)){
     let next=-7;
     if(s.current.length<2){
      if(s.first(s.previous)===0x2e||s.prevKind===4)return -4;
      next=10;if(kind===1&&s.prevKind===19)return -7;
     }
     s.advance();if(next<0)return next;state=next;break;
    }
    if(kind===11){
     s.closing=1;if(s.brackets.failed||!s.brackets.stack.length)return -4;
     s.bracket(s.current);s.closing=0;s.advance();
     if(s.previous2.type===19&&s.previous.type===11&&s.previous.length===1&&[0x201d,0x201e].includes(s.first(s.previous)))return -7;
     return -4;
    }
    if(kind===12||kind===18)return -4;
    if(kind===13&&sentenceSingleQuote(s.first(s.current))){s.quoteAdjust(s.current,false);s.normalizeQuotes();s.advance();return -4;}
    if(kind===13)return -4;
    return s.prevKind===19?-7:-2;
   case 10:
    if(kind===12){s.advance();state=0;break;}
    if(s.quote[0]>=1||s.quote[4]>=1)return -4;
    return !s.closing&&!s.brackets.failed&&s.brackets.stack.length?-5:-7;
   default:throw new Error('原标点后状态无效');
  }
 }
 throw new Error('原标点后扫描未收敛');
}
export function scanNativeSentenceClosing(s){
 let state=0;const initialPrevious=s.prevKind;
 for(let steps=0;steps<4096;steps++){
  if(s.stopped())return -7;if(s.kind===19)return -6;
  const kind=s.kind;
  if(state===0)state=s.quote[0]>0||s.quote[4]>0?20:10;
  switch(kind){
   case 1:
    if(!s.closing&&s.current.length===1&&s.prevKind===13){s.advance();return -5;}
    if(state===10){const next=s.current.length===1&&([11,13].includes(s.prevKind)||!s.brackets.failed&&s.brackets.stack.length)?-5:-7;s.advance();return next;}
    s.advance();break;
   case 2:s.advance();break;
   case 3:
    if(initialPrevious===5&&s.prevKind===1&&s.previous.length===1&&(s.bits(s.current)&2))return -2;
    return s.prevKind===13||state===10&&!s.closing&&(s.prevKind===11||!s.brackets.failed&&s.brackets.stack.length)?-5:-7;
   case 11:{
    const clear=!s.brackets.failed&&s.brackets.stack.length>0;s.bracket(s.current);if(!clear)s.closing=1;s.advance();break;
   }
   case 12:case 18:s.advance();break;
   case 13:{
    const double=sentenceDoubleQuote(s.first(s.current));s.quoteAdjust(s.current,false);s.normalizeQuotes();if(double)state=state===10?20:0;s.advance();break;
   }
   case 14:return -2;
   default:return -7;
  }
 }
 throw new Error('原右引号后扫描未收敛');
}
export function scanNativeSentenceAfterTerminal(s){
 for(let steps=0;steps<4096;steps++){
  if(s.stopped())return -7;
  if(sentenceSpaceType(s.kind)){s.advance();continue;}
  if(s.kind===19){s.advance();continue;}
  if(s.kind===11){s.advance();return -5;}
  if(s.kind===12){s.advance();return -3;}
  s.flag310=1;return -7;
 }
 throw new Error('原中式终止后扫描未收敛');
}
export function scanNativeSentenceNext(s){
 for(let steps=0;steps<4096;steps++){
  if(s.stopped())return -7;if(s.kind===19)return -6;
  const kind=s.kind;
  if(sentenceSpaceType(kind)){s.advance();continue;}
  if(kind===10)return -7;
  if(kind===11)return -4;
  if(kind===13)return s.prevKind!==1?-2:-7;
  if(sentenceWordType(kind)){
   if(kind===4&&(s.current.length===2||s.flag310))return -7;
   const low=!(s.bits(s.current)&1)&&!(s.current.attribute&0x40);
   const prev=s.previous2.type;
   if(!low)return -7;
   const closingChineseQuote=prev===19&&s.previous.type===11&&s.previous.length===1&&[0x201d,0x201e].includes(s.first(s.previous));
   if(low&&(s.prevKind===1&&(prev===12||[11,13].includes(prev))||closingChineseQuote)){s.flag310=1;return -7;}
   return -2;
  }
  if([15,27,28,29,32].includes(kind)){if(s.dotted){s.dotted=0;return -2;}return -7;}
  return -2;
 }
 throw new Error('原后词扫描未收敛');
}
