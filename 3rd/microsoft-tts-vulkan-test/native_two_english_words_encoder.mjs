/** 保留仅支持两个普通词的既有研究接口。 */
import {createNativeEnglishPhraseEncoder,loadNativeEnglishPhraseEncoder} from './native_english_phrase_encoder.mjs';
const invalid=()=>new Error('双英文普通词编码器输入无效或未覆盖');
function onlyTwo(encoder){
  return Object.freeze({prepare(text,options){
    if(typeof text!=='string'||!/^[A-Za-z]+ [A-Za-z]+$/u.test(text))throw invalid();
    return encoder.prepare(text,options);
  }});
}
export function createNativeTwoEnglishWordsEncoder(options){return onlyTwo(createNativeEnglishPhraseEncoder(options));}
export function loadNativeTwoEnglishWordsEncoder(directory){return onlyTwo(loadNativeEnglishPhraseEncoder(directory));}
