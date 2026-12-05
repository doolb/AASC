/** 受限大小写网络片段及拼读组合；不覆盖完整请求或生产路径。 */
import {loadNativeCaseNetwork} from './native_case_network.mjs';
import {loadNativeSpellout} from './native_spellout.mjs';
import {loadNativeLexicon} from './native_lexicon.mjs';
import {loadNativePhoneConverter} from './native_phone_converter.mjs';
const invalid=()=>new Error('原大小写发音组合无效或未覆盖');
export function createNativeCasePronouncer({network,spell,lexicon,delimiter,wordDelimiter}={}){
  if(!network||typeof network.match!=='function'||!spell||typeof spell.lookup!=='function'||!lexicon||typeof lexicon.pronunciations!=='function'||
    !Number.isInteger(delimiter)||delimiter<1||delimiter>255||!Number.isInteger(wordDelimiter)||wordDelimiter<1||wordDelimiter>255||delimiter===wordDelimiter)throw invalid();
  return Object.freeze({prepare(text){
    if(typeof text!=='string'||!/^[A-Za-z]+$/u.test(text)||text.length>127)throw invalid();
    const result=network.match(text);if(!result||!result.matched||result.consumed!==text.length||typeof result.output!=='string')throw invalid();
    const tokens=result.output.split(' ');if(!tokens.length||tokens.length>127||tokens.some((x)=>!x))throw invalid();
    const fragments=tokens.map((token)=>{
      const match=/^([A-Z])\/SPELL$/u.exec(token);let phones;
      if(match)phones=spell.lookup(match[1]);
      else {
        if(!/^[A-Za-z]+$/u.test(token))throw invalid();const choices=lexicon.pronunciations(token);
        if(!Array.isArray(choices)||choices.length!==1||typeof choices[0].phones!=='string'||!choices[0].phones.length)throw invalid();
        phones=Array.from({length:choices[0].phones.length},(_,i)=>choices[0].phones.charCodeAt(i));
      }
      if(!Array.isArray(phones)||!phones.length||phones.some((code)=>!Number.isInteger(code)||code<1||code>255||code===wordDelimiter))throw invalid();
      return Object.freeze({token,phones:Object.freeze([...phones])});
    });
    const phones=[];for(const fragment of fragments){if(phones.length)phones.push(delimiter);phones.push(...fragment.phones);if(phones.length>384)throw invalid();}
    return Object.freeze({fragments:Object.freeze(fragments),phones:Object.freeze(phones)});
  }});
}
export function loadNativeCasePronouncer(directory){
  const network=loadNativeCaseNetwork(directory),spell=loadNativeSpellout(directory),lexicon=loadNativeLexicon(directory,'EnUS'),converter=loadNativePhoneConverter(directory,'EnUS');
  if(!network||!spell||!lexicon||!converter)throw invalid();return createNativeCasePronouncer({network,spell,lexicon,delimiter:converter.lookup('-'),wordDelimiter:converter.lookup('&')});
}
