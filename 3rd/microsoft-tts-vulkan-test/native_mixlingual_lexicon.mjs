/** 只读复用原混语词典；此局部查询不是完整的文本或语音服务。 */
import {loadLanguageResource} from './language_resources.mjs';
import {parseNativeLexicon,selectNativePronunciation} from './native_lexicon.mjs';

const TYPE='461fd77bb1e76445adee81354818a303',INSTANCE='029ca9f9906586459eb4457690c1a3c4';
const invalid=()=>new Error('原混语词典无效或未覆盖');
export function createNativeMixlingualLexicon(lexicon){
  if(!lexicon||lexicon.language!==2052||typeof lexicon.pronunciations!=='function')throw invalid();
  return Object.freeze({lookup(word){
    if(typeof word!=='string'||!word.length||word.length>127||/[\u0000-\u001f]/u.test(word))throw invalid();
    // 原 21367c 在 mixlingual 范围以属性 80 精确选择，未命中不能回退首个候选。
    const choices=lexicon.pronunciations(word),phones=selectNativePronunciation(choices,80);
    if(phones===null)return null;
    if(typeof phones!=='string'||!phones.length||phones.length>384)throw invalid();
    const ids=Array.from({length:phones.length},(_,index)=>phones.charCodeAt(index));
    if(ids.some((id)=>id===0))throw invalid();return Object.freeze(ids);
  }});
}
export function loadNativeMixlingualLexicon(directory){
  const bytes=loadLanguageResource(directory,'ZhCN.mixlingual.dat',TYPE,INSTANCE,32*1024*1024);
  return bytes?createNativeMixlingualLexicon(parseNativeLexicon(bytes)):null;
}
