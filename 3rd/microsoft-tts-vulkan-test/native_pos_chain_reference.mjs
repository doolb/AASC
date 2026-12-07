/** 严格还原隔离原229940的每次真实词性调用；不用于生成运行时输入。 */
import{readCasePronunciationReference}from'./case_pronunciation_reference.mjs';
const invalid=()=>new Error('原完整词性链参考无效或不完整');
export function parseNativePosChainReference(events){
 if(!Array.isArray(events)||!events.length||events.length>65536)throw invalid();
 const groups=[];let current=null;
 const finish=()=>{if(current&&current.before.length!==current.after.length)throw invalid();};
 for(const event of events){
  if(![23,24].includes(event?.call))continue;
  if(event.status!==0||!Number.isInteger(event.flags)||event.flags<0||event.flags>65535||!Number.isInteger(event.lex)||event.lex<0||event.lex>3||typeof event.text!=='string'||!event.text||typeof event.scope!=='string'||!Array.isArray(event.phones)||event.phones.length!==event.auxiliary||event.scope.length>256||event.phones.length>256||!Number.isInteger(event.caller)||event.caller<0)throw invalid();
  const ids=values=>values.map(value=>{if(!Number.isInteger(value)||value<1||value>65535)throw invalid();return value-1;});
  const token={word:event.text,tag:event.flags,kind:event.lex,variants:ids(Array.from(event.scope,value=>value.charCodeAt(0))),candidates:ids(event.phones)};
  if(event.call===23){
   if(current?.after.length){finish();current=null;}
   if(!current){current={caller:event.caller,before:[],after:[]};groups.push(current);}
   if(current.caller!==event.caller||current.before.length>=1024)throw invalid();current.before.push(token);continue;
  }
  if(!current||current.caller!==event.caller||current.after.length>=current.before.length||current.before[current.after.length].word!==token.word)throw invalid();current.after.push(token);
 }
 finish();if(!groups.length)throw invalid();return groups;
}
export function readNativePosChainReference(directory){return parseNativePosChainReference(readCasePronunciationReference(directory));}
