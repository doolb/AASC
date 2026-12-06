import{isNativeEnglishPronunciationWord}from'./native_english_word_text.mjs';
/** 受限大小写网络片段及拼读组合；不覆盖完整请求或生产路径。 */
import {loadNativeCaseNetwork} from './native_case_network.mjs';
import {loadNativeSpellout} from './native_spellout.mjs';
import {loadNativeLexicon} from './native_lexicon.mjs';
import {loadNativePhoneConverter} from './native_phone_converter.mjs';
import {loadNativeLts} from './native_lts.mjs';
import {loadNativeSyllables} from './native_syllables.mjs';
import {loadNativeCompoundFragment} from './native_compound_fragment.mjs';
const invalid=()=>new Error('原大小写发音组合无效或未覆盖');
export function createNativeCasePronouncer({network,spell,lexicon,delimiter,wordDelimiter,unknown=null,pronunciation=null,lexical=null}={}){
  if(!network||typeof network.match!=='function'||!spell||typeof spell.lookup!=='function'||!lexicon||typeof lexicon.pronunciations!=='function'||
    unknown!==null&&typeof unknown!=='function'||pronunciation!==null&&typeof pronunciation!=='function'||lexical!==null&&typeof lexical!=='function'||!Number.isInteger(delimiter)||delimiter<1||delimiter>255||!Number.isInteger(wordDelimiter)||wordDelimiter<1||wordDelimiter>255||delimiter===wordDelimiter)throw invalid();
  const prepare=(text,optional=false)=>{
    if(typeof text!=='string'||!isNativeEnglishPronunciationWord(text)||text.length>127)throw invalid();
    const result=network.match(text);if(!result||typeof result.matched!=='boolean'||typeof result.output!=='string')throw invalid();
    if(!result.matched){if(optional&&result.consumed===0&&result.output==='')return null;throw invalid();}
    if(result.consumed!==text.length)throw invalid();
    const tokens=result.output.split(' ');if(!tokens.length||tokens.length>127||tokens.some((x)=>!x))throw invalid();
    const fragments=tokens.map((token)=>{
      const match=/^([A-Z])\/SPELL$/u.exec(token),annotation=/^\[([^\[\]]+)\]\/PRONUNCIATION$/u.exec(token);let phones;
      if(match)phones=spell.lookup(match[1]);
      else if(annotation){
        // 原19eeac将网络的显式发音中所有加号换为空格，再调用原音素表转换。
        if(!pronunciation)throw invalid();phones=pronunciation(annotation[1].replace(/\+/gu,' '));
      }
      else if(/^[A-Za-z]$/u.test(token))phones=spell.lookup(token);
      else {
        if(!/^[A-Za-z]+$/u.test(token))throw invalid();
        if(lexical){
          // 当前网络flags0的原模式7先调用模式1，只有非负且空输出才后备LTS。
          const result=lexical(token);if(!result||![0,1].includes(result.status)||typeof result.phones!=='string'||result.status===1&&result.phones.length)throw invalid();
          if(result.phones.length)phones=Array.from(result.phones,ch=>ch.charCodeAt(0));
          else {if(!unknown)throw invalid();phones=unknown(token);}
        }else{
          const choices=lexicon.pronunciations(token);if(!Array.isArray(choices)||choices.length>1)throw invalid();
          if(!choices.length){if(!unknown)throw invalid();phones=unknown(token);}
          else {
            if(typeof choices[0].phones!=='string'||!choices[0].phones.length)throw invalid();
            phones=Array.from({length:choices[0].phones.length},(_,i)=>choices[0].phones.charCodeAt(i));
          }
        }
      }
      if(!Array.isArray(phones)||!phones.length||phones.some((code)=>!Number.isInteger(code)||code<1||code>255||code===wordDelimiter))throw invalid();
      return Object.freeze({token,phones:Object.freeze([...phones])});
    });
    const phones=[];for(const fragment of fragments){if(phones.length)phones.push(delimiter);phones.push(...fragment.phones);if(phones.length>384)throw invalid();}
    return Object.freeze({fragments:Object.freeze(fragments),phones:Object.freeze(phones)});
  };
  return Object.freeze({prepare:text=>prepare(text),tryPrepare:text=>prepare(text,true)});
}
export function loadNativeCasePronouncer(directory){
  const network=loadNativeCaseNetwork(directory),spell=loadNativeSpellout(directory),lexicon=loadNativeLexicon(directory,'EnUS'),converter=loadNativePhoneConverter(directory,'EnUS');
  if(!network||!spell||!lexicon||!converter)throw invalid();let lts=null,syllables=null,provider=null;
  const unknown=(word)=>{
    if(!lts)lts=loadNativeLts(directory);if(!syllables)syllables=loadNativeSyllables(directory,'EnUS');if(!lts||!syllables)throw invalid();
    const phones=lts.pronounce(word).trim();if(!phones)throw invalid();return syllables.encodeIds(phones.split(/\s+/u));
  };
  const pronunciation=(text)=>{const result=converter.convert(text,384);if(result.status!==0||result.truncated)throw invalid();return result.ids;};
  const lexical=word=>{if(!provider)provider=loadNativeCompoundFragment(directory);if(!provider)throw invalid();return provider.prepare(word);};
  return createNativeCasePronouncer({network,spell,lexicon,delimiter:converter.lookup('-'),wordDelimiter:converter.lookup('&'),unknown,pronunciation,lexical});
}
