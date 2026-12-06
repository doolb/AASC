/** 原1bbf28/148680独立句界研究；当前只接受已核验晓晓实际语言配置。 */
import {nativeSentenceCharacter,isNativeSentenceCrtSpace} from './native_sentence_character.mjs';
import {isNativeSentenceSpace} from './native_sentence_space.mjs';
import {createNativeSentenceScanState} from './native_sentence_scan_state.mjs';
import {scanNativeSentenceStart} from './native_sentence_scan_start.mjs';
import {scanNativeSentenceBody} from './native_sentence_scan_body.mjs';
import {scanNativeSentenceTerminal,scanNativeSentenceClosing,scanNativeSentenceAfterTerminal,scanNativeSentenceNext} from './native_sentence_scan_tail.mjs';
const invalid=()=>new Error('原句界配置或输入无效/未覆盖');
export function createNativeSentenceScanner(options){
 if(!options||options.language!==2052||options.mode!==0||options.groupBrackets!==true||options.otherListsAbsent!==true||!options.special||!options.abbreviation||options.onToken!==undefined&&typeof options.onToken!=='function'||options.onState!==undefined&&typeof options.onState!=='function')throw invalid();
 let lastResult={scannerOffset:0,flag310:0,flag314:0};
 const brackets={failed:false,stack:[]},quote=Array(8).fill(0),tokenOptions={...options,classify:nativeSentenceCharacter};
 const handlers=new Map([[-1,scanNativeSentenceStart],[-2,scanNativeSentenceBody],[-3,scanNativeSentenceTerminal],[-4,scanNativeSentenceClosing],[-5,scanNativeSentenceNext],[-6,scanNativeSentenceAfterTerminal]]);
 return Object.freeze({reset(){brackets.failed=false;brackets.stack=[];quote.fill(0);lastResult={...lastResult,flag310:0,flag314:0};},scan(text){
  if(typeof text!=='string'||text.length>65536)throw invalid();
  const report=stage=>{if(options.onState)options.onState({stage,failed:Number(brackets.failed),top:brackets.failed?50:brackets.stack.length-1});};report('begin');
  let leading=0;while(leading<Math.min(text.length,500)&&isNativeSentenceSpace(text.charCodeAt(leading)))leading++;
  if(leading>=500){report('end');return Object.freeze({status:1,length:500,flag:0,...lastResult});}
  const s=createNativeSentenceScanState(text.slice(leading),tokenOptions,brackets,quote);s.advance();let state=-1;
  for(let steps=0;state!==-7;steps++){
   if(steps>4096||!handlers.has(state))throw invalid();state=handlers.get(state)(s);
  }
  const result=s.finalize();lastResult=result;let length=leading+result.scannerOffset,flag=Number(result.flag310!==0||result.flag314!==0);
  if(length===0&&text.length)length=1;
  if(length>500){
   length=leading;
   if(leading===0){
    let at=499;while(at>=0&&!isNativeSentenceCrtSpace(text.charCodeAt(at))&&![10,11,13,0x8d].includes(text.charCodeAt(at)))at--;
    while(at>=0&&(isNativeSentenceCrtSpace(text.charCodeAt(at))||[10,11,13,0x8d].includes(text.charCodeAt(at))))at--;
    length=at<0?500:at+1;
   }
   flag=0;
  }
  report('end');return Object.freeze({status:1,length,flag,...result});
 }});
}
