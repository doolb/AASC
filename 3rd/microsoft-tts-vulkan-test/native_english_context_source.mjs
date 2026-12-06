/** 英文FCS前词音素：保留原初始候选阶段，不能使用后续拼读/混语覆盖倒推。 */
import {selectNativePronunciation} from './native_lexicon.mjs';
const invalid=()=>new Error('英文上下文源音素输入无效或未覆盖');
export function projectNativeEnglishContextSource(lexicon,word,tag,encoded){
 if(!lexicon||typeof lexicon.pronunciations!=='function'||typeof word!=='string'||!word.length||word.length>127||!Number.isInteger(tag)||tag<0||tag>65535)throw invalid();
 const candidates=lexicon.pronunciations(word);
 if(!Array.isArray(candidates)||candidates.length>512)throw invalid();
 // 原source10先写精确词性或首词典候选。W/WA随后source8拼读与source3混语
 // 都发生在中文FCS之后，因此即使最终编码只有backendIds也必须保留此源。
 let ids;
 if(candidates.length){
  if(candidates.some(candidate=>!candidate||typeof candidate.phones!=='string'||!candidate.phones.length||!Array.isArray(candidate.groups)))throw invalid();
  const phones=selectNativePronunciation(candidates,tag)||candidates[0].phones;
  ids=Array.from({length:phones.length},(_,index)=>phones.charCodeAt(index));
 }else ids=encoded?.sourceIds??null;
 // 已验证的无词典普通LTS/大小写/拼读提供器在FCS前完成，保留其真实源。
 // 尚无初始源的混语分支不能冒充空发音，调用者继续保留未就绪保护。
 if(ids===null)return null;
 if(!Array.isArray(ids)||!ids.length||ids.length>384||ids.some(id=>!Number.isInteger(id)||id<1||id>255))throw invalid();
 return Object.freeze([...ids]);
}
