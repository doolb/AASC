/** 原1ba310普通扫描，固定晓晓语言2052；额外十张词表已由资源入口校验为空。 */
import {sentenceSpaceType,sentenceWordType,sentenceSingleQuote,sentenceDoubleQuote} from './native_sentence_scan_state.mjs';
const lowerAscii=text=>text.replace(/[A-Z]/gu,char=>char.toLowerCase());
export function scanNativeSentenceBody(s){
 let state=0,quoteAnchor=0;
 for(let steps=0;steps<4096;steps++){
  if(s.stopped())return -7;
  const kind=s.kind,token=s.current,previous=s.previous,previous2=s.previous2;
  switch(state){
   case 0:
    if(sentenceSpaceType(kind)){state=90;s.advance();break;}
    if(sentenceWordType(kind)){
     s.flag310=0;s.closing=0;if(s.wordQuote())s.normalizeQuotes();
     if(kind===3){state=token.length===1?10:token.length%2?15:0;s.advance();break;}
     if(kind===4){s.advance();return -3;}
     if(kind===5&&['ps.','p.s.'].includes(lowerAscii(s.view(token)))&&previous.type===0){s.advance();break;}
     // kind6/7的额外词表当前为空；保留原点后状态，用于已覆盖的kind5。
     if(kind===7&&['dr.','st.'].includes(lowerAscii(s.view(token)))&&s.bits(previous2)&1)token.type=5;
     state=30;s.advance();break;
    }
    if(kind===10){s.bracket(token);s.colon=0;s.advance();break;}
    if(kind===11){
     if([12,19].includes(s.prevKind)&&!s.brackets.failed&&s.brackets.stack.length&&s.spacePosition<=s.brackets.stack.at(-1).start){s.closing=1;s.bracket(token);s.colon=0;s.advance();return -5;}
     s.bracket(token);s.colon=0;s.advance();break;
    }
    if(kind===12||kind===19){s.flag310=1;s.advance();return -3;}
    if(kind===13){state=5;s.advance();break;}
    if(kind===14){
     const numericPrevious=s.numeric(previous)||s.numeric(previous2);
     if(!s.colon){if(s.first(token)===0x3a&&!numericPrevious){s.colon=1;state=20;}}
     else if(s.first(token)!==0x3a||!numericPrevious)state=20;
     s.advance();break;
    }
    if(kind===16||kind===17)return -7;
    if(kind===8||kind===9||kind===18){state=80;s.advance();break;}
    s.advance();break;
   case 5:{
    const numeric=s.numeric(token);let open;
    if(previous2.type<2||previous2.type===10){open=true;quoteAnchor=token.start;}
    else{open=previous.start===quoteAnchor;if(open)quoteAnchor=token.start;}
    // 原内部flag分支读取482770[0/1]，两者alnum位都为0，不能借现代Unicode改变它。
    s.quoteAdjust(previous,open,false,numeric);s.normalizeQuotes();state=0;break;
   }
   case 10:
    state=0;
    if(kind===12&&s.first(token)===0x2e){
     const exempt=previous2.type===27&&s.first(previous2)===0xb0||previous2.type===15&&[0xba,0x2da].includes(s.first(previous2));
     if(exempt){s.advance();return -3;}state=30;s.advance();
    }
    break;
   case 15:
    state=0;
    if(kind===12&&s.first(token)===0x2e){
     const word=s.view(previous);let valid=true;
     for(let index=0;index<word.length;index++){if(index%2?word.charCodeAt(index)!==0x2e:!(s.options.classify(word.charCodeAt(index))&1)){valid=false;break;}}
     if(valid)s.advance();
    }
    break;
   case 20:
    state=0;if(sentenceSpaceType(kind)){state=25;s.advance();}break;
   case 25:
    if(sentenceSpaceType(kind)){s.advance();break;}return -1;
   case 30:
    if(s.prevKind===7){if(kind===1&&token.length>1){s.flag310=1;return -7;}state=0;break;}
    s.dotted=1;
    if(sentenceSpaceType(kind)){if(token.length<2){state=40;s.advance();break;}s.flag310=1;return -4;}
    if(kind===11&&previous2.type!==10||kind===12||kind===18||kind===13&&sentenceDoubleQuote(s.first(token))){s.flag310=1;return -4;}
    if(kind===16||kind===17){if(previous2.type!==0||lowerAscii(s.view(previous))==='no.')s.flag310=1;return -7;}
    state=0;break;
   case 40:
    if(kind===11||kind===12){s.flag310=1;return -4;}
    if(kind===16||kind===17)return -7;
    if(previous2.type===6&&!s.numeric(token)&&!(s.bits(token)&2)){s.flag310=1;return -7;}
    // 原1b6564/6478/6ec8和直接词表查询在实际空额外词表下均不命中。
    state=0;break;
   case 60:
    if(kind===10){s.flag310=1;return -4;}
    if(kind>10){
     if(kind===11||kind===12){s.flag310=1;return -4;}
     if(kind===13)return -7;
     if(kind===26){s.advance();break;}state=0;break;
    }
    if(!sentenceWordType(kind)){state=0;break;}
    if(!(s.bits(token)&2)||s.numeric(token)||previous.length>1||previous2.type===12){
     s.flag310=1;
     if(s.prevKind===26){
      s.finalize();s.current={...previous};s.kind=s.prevKind;s.previous={...previous2};s.prevKind=previous2.type;
      if(s.queue.length<4){s.previous2={...s.previous2,type:0,start:0,length:0,attribute:0,flags:0,end:0};s.prevKind=0;}
      else{s.previous2={...s.queue.at(-3)};s.prevKind=s.previous2.type;s.queue.pop();}
     }
     return -7;
    }
    state=0;break;
   case 80:
    s.flag310=1;
    if(sentenceSpaceType(kind)){state=60;if([8,12].includes(previous2.type))previous.type=12;s.advance();break;}
    if(kind===8||kind===9||kind===13||kind===12&&previous.type===8&&s.first(token)===0x2e){s.advance();break;}
    state=0;break;
   case 90:state=0;break;
   default:throw new Error('原普通句界状态无效');
  }
 }
 throw new Error('原普通句界扫描未收敛');
}
