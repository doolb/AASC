import{isNativeEnglishPronunciationWord}from'./native_english_word_text.mjs';
/** 受限跨语言普通词发音研究；不承担断句、韵律或服务。 */
import {loadNativeLexicon,selectNativePronunciation} from './native_lexicon.mjs';
import {loadNativeMixlingualLexicon} from './native_mixlingual_lexicon.mjs';
import {loadNativeCrossPhoneMapping} from './native_cross_phone_mapping.mjs';
const invalid=()=>new Error('跨语言普通词发音输入无效或未覆盖');

/** 复制原首候选，再按原精确词性选择覆盖；特殊提供者不能静默回退。 */
export function createNativeCrossWordPronouncer({lexicon,mixlingual,mapping}={}){
  if(!lexicon||typeof lexicon.pronunciations!=='function'||!mixlingual||typeof mixlingual.lookup!=='function'||!mapping||typeof mapping.convert!=='function')throw invalid();
  return Object.freeze({prepare(word,tag){
    if(typeof word!=='string'||word.length<2||word.length>127||!isNativeEnglishPronunciationWord(word)||/^[A-Z]{2}$/u.test(word)||!Number.isInteger(tag)||tag<0||tag>65535)throw invalid();
    // 原混语词典可能命中任意长度；命中时必须转交已核验的混语路径。
    if(mixlingual.lookup(word)!==null)throw invalid();
    const candidates=lexicon.pronunciations(word);
    if(!Array.isArray(candidates)||!candidates.length||candidates.length>512||candidates.some((item)=>!item||typeof item.phones!=='string'||!item.phones.length||!Array.isArray(item.groups)))throw invalid();
    let selected;try{selected=selectNativePronunciation(candidates,tag)||candidates[0].phones;}catch{throw invalid();}
    const sourceIds=Array.from({length:selected.length},(_,index)=>selected.charCodeAt(index));
    if(sourceIds.length>384||sourceIds.some((value)=>!Number.isInteger(value)||value<1||value>255))throw invalid();
    const converted=mapping.convert(sourceIds);
    if(!converted||converted.status!==0||converted.truncated||!Array.isArray(converted.ids)||!converted.ids.length||converted.ids.some((value)=>!Number.isInteger(value)||value<1||value>65535))throw invalid();
    return Object.freeze({sourceIds:Object.freeze(sourceIds),backendIds:Object.freeze([...converted.ids]),candidateCount:candidates.length});
  }});
}
export function loadNativeCrossWordPronouncer(directory){
  const lexicon=loadNativeLexicon(directory,'EnUS'),mixlingual=loadNativeMixlingualLexicon(directory),mapping=loadNativeCrossPhoneMapping(directory);
  return createNativeCrossWordPronouncer({lexicon,mixlingual,mapping});
}
