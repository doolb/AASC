/** 原句界的词元历史、括号/引号及预读快照；只使用独立词元和本地资源。 */
import {projectNativeSentenceTokenMachine} from './native_sentence_token_machine.mjs';
import {isNativeSentenceSpace} from './native_sentence_space.mjs';
import {nativeSentenceCharacter as classify,isNativeSentenceCrtDigit} from './native_sentence_character.mjs';
const empty=()=>({status:0,type:0,start:0,length:0,attribute:0,flags:0,end:0});
export const sentenceWordType=type=>type>=3&&type<=7;
export const sentenceSpaceType=type=>type===1||type===2;
export const sentenceSingleQuote=code=>[0x27,0x91,0x92,0x2018,0x2019,0x201a,0x201b,0x2039,0x203a].includes(code);
export const sentenceDoubleQuote=code=>[0x22,0x93,0x94,0xab,0xbb,0x201c,0x201d,0x201e,0x201f].includes(code);
const bracketPairs=[[0x28,0x29],[0x7b,0x7d],[0x5b,0x5d],[0x2018,0x2019],[0x201c,0x201d],[0x300c,0x300d],[0x300e,0x300f],[0x3010,0x3011],[0x300a,0x300b],[0x3008,0x3009],[0xff08,0xff09],[0xff5b,0xff5d],[0xff3b,0xff3d],[0xff62,0xff63]];
export function createNativeSentenceScanState(text,options,brackets,quote){
 const s={text,options,brackets,index:0,current:empty(),previous:empty(),previous2:empty(),kind:0,prevKind:0,quote,queue:[],words:0,wordUnits:0,units:0,semicolonWords:0,semicolon:0,flag310:0,flag314:0,closing:0,colon:0,dotted:0,spacePosition:0,caseState:{upper:0,lower:0}};
 s.code=index=>index>=0&&index<text.length?text.charCodeAt(index):0;
 s.first=token=>s.code(token.start);
 s.view=token=>text.slice(token.start,token.start+token.length);
 s.bits=token=>classify(s.first(token));
 s.numeric=token=>token.type===4||token.type===3&&isNativeSentenceCrtDigit(s.first(token));
 s.stopped=()=>!!s.current.flags||s.current.length===1&&s.first(s.current)===0;
 s.advance=()=>{
  s.previous2={...s.previous};s.previous={...s.current};s.prevKind=s.previous.type;
  const before=s.index;s.current={...projectNativeSentenceTokenMachine(text,s.index,{...options,caseState:s.caseState})};s.index=s.current.end;s.kind=s.current.type;
  if(options.onToken)options.onToken({before,...s.current});
  if(!s.stopped()){
   if(sentenceWordType(s.kind)){
    s.words++;s.wordUnits+=s.current.length;if(s.semicolon)s.semicolonWords++;
   }
   if([12,18].includes(s.kind)||sentenceWordType(s.kind)&&s.semicolon)s.semicolon=0;
   if(s.kind===14&&s.first(s.current)===0x3b)s.semicolon=1;
   if(s.kind===16)s.flag314=1;
   if(!sentenceSpaceType(s.kind)&&s.kind!==16)s.units+=s.current.length;
  }
  s.queue.push({...s.current});
 };
 s.bracket=token=>{
  if(brackets.failed)return;
  const code=s.first(token),pair=bracketPairs.find(pair=>pair.includes(code));if(!pair)return;
  if(code===pair[0]){
   if(brackets.stack.length>=50){brackets.failed=true;return;}
   brackets.stack.push({code,start:token.start});
  }else if(brackets.stack.length)brackets.stack.pop();
 };
 s.quoteAdjust=(token,open,inside=false,numeric=false)=>{
  let code=s.first(token);const q=s.quote;
  if(code===0xab||code===0xbb){if(code===0xab){if(q[4]===0)q[7]=token.start;q[4]++;}else q[4]--;return;}
  if(token.type!==13)code=s.code(token.start+token.length-1);
  if(sentenceDoubleQuote(code)){if(open){if(q[0]===0)q[6]=token.start;q[0]++;}else q[0]--;return;}
  if(sentenceSingleQuote(code)){
   if(inside){q[2]++;return;}
   if(open){if(q[1]===0)q[5]=token.start;if(numeric)q[3]++;q[1]++;}else q[1]--;
  }
 };
 s.normalizeQuotes=()=>{
  const q=s.quote;if(q[0]<0){q[0]=0;q[6]=0;}if(q[4]<0){q[4]=0;q[7]=0;}if(q[1]<0){q[1]=q[2]=q[3]=q[5]=0;}
 };
 s.wordQuote=()=>{
  const token=s.current,last=s.code(token.start+token.length-1);if(!sentenceSingleQuote(last))return false;
  const previous=s.code(token.start+token.length-2),possessive=token.length>1&&(previous===0x53||previous===0x73);
  s.quoteAdjust(token,false,possessive);return true;
 };
 s.save=()=>({index:s.index,current:{...s.current},previous:{...s.previous},previous2:{...s.previous2},words:s.words,wordUnits:s.wordUnits,units:s.units,quote:[...s.quote],stack:brackets.stack.map(item=>({...item})),bracketFailed:brackets.failed,queueLength:s.queue.length});
 s.restore=snapshot=>{
  for(const name of ['index','words','wordUnits','units'])s[name]=snapshot[name];
  for(const name of ['current','previous','previous2'])s[name]={...snapshot[name]};
  s.quote.splice(0,8,...snapshot.quote);brackets.stack=snapshot.stack.map(item=>({...item}));brackets.failed=snapshot.bracketFailed;
  s.queue.length=snapshot.queueLength;s.kind=s.current.type;s.prevKind=s.previous.type;
 };
 s.finalize=()=>{
  if(s.kind===16)s.advance();let offset=s.current.start;
  if(s.current.flags&&offset===0)offset=s.current.length;
  while(offset>0&&isNativeSentenceSpace(s.code(offset-1)))offset--;
  if(!(s.current.length===1&&s.first(s.current)===0)&&!(s.current.flags&&s.current.start===0)){
   if(!sentenceSpaceType(s.kind)&&s.kind!==16){if(sentenceWordType(s.kind)){s.wordUnits-=s.current.length;s.words--;}s.units-=s.current.length;}
  }
  return {scannerOffset:offset,flag310:s.flag310,flag314:s.flag314};
 };
 return s;
}
