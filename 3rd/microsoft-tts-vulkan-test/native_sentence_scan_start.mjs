/** 原1b9c70开头的括号/引号/罗马序号保护及快照回退。 */
import {sentenceSpaceType} from './native_sentence_scan_state.mjs';
import {isNativeSentenceCrtDigit} from './native_sentence_character.mjs';
const roman=text=>/^[iIvVxXlLcCdDmM]*$/u.test(text);
export function scanNativeSentenceStart(s){
 let state=0,snapshot=null;
 for(let steps=0;steps<4096;steps++){
  if(s.stopped())return -7;
  const kind=s.kind;
  if(kind===19){if(snapshot&&!s.brackets.failed&&s.brackets.stack.length){s.restore(snapshot);return -2;}return -6;}
  switch(state){
   case 0:
    if(sentenceSpaceType(kind)){s.advance();break;}
    if(kind===10){s.bracket(s.current);state=10;s.advance();break;}
    if(kind===13){s.quoteAdjust(s.current,true);s.advance();break;}
    state=50;break;
   case 10:
    if(sentenceSpaceType(kind)){s.advance();break;}
    if(kind===10||kind===11){s.bracket(s.current);s.advance();break;}
    state=50;break;
   case 50:{
    if(sentenceSpaceType(kind)){s.advance();break;}
    if(kind===3){
     const text=s.view(s.current);
     if(text.length>1&&!isNativeSentenceCrtDigit(s.first(s.current))&&!text.slice(1).includes('.')&&!roman(text))return -2;
     if(s.colon&&s.current.length!==1)return -2;
     snapshot=s.save();state=60;s.advance();break;
    }
    if(kind===4){if(s.colon&&s.current.length>2)return -2;state=70;s.advance();break;}
    return -2;
   }
   case 60:
    if(sentenceSpaceType(kind)){state=90;s.advance();break;}
    if(kind===11){s.bracket(s.current);state=70;s.advance();break;}
    if(kind===12&&s.first(s.current)===0x2e){state=70;s.advance();break;}
    state=80;break;
   case 70:
    if(sentenceSpaceType(kind)){s.spacePosition=s.current.start;s.advance();return -2;}
    if(kind===11){s.bracket(s.current);s.advance();break;}
    if(kind===12){if(s.first(s.current)!==0x2e)state=80;else s.advance();break;}
    state=80;break;
   case 80:if(snapshot)s.restore(snapshot);return -2;
   case 90:
    if(kind===11){s.bracket(s.current);state=70;s.advance();break;}
    state=80;break;
   default:throw new Error('原句首状态无效');
  }
 }
 throw new Error('原句首扫描未收敛');
}
