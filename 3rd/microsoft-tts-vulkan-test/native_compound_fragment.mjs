/** 原复合词模式1片段发音；仅此模式按175a50选择索引0，不代替上下文发音选择。 */
import {loadNativeLexicon} from './native_lexicon.mjs';
import {loadNativeEnglishMorphology} from './native_english_morphology.mjs';
const MISS=-2147188713;
const invalid=()=>new Error('原复合词片段提供器输入或结果无效');
const statusValid=value=>Number.isInteger(value)&&value>=-2147483648&&value<=2147483647;
export function createNativeCompoundFragment({lookup}={}){
  if(typeof lookup!=='function')throw invalid();
  return Object.freeze({prepare(word,capacity=384){
    if(typeof word!=='string'||!word.length||word.length>127||!/^[A-Za-z']+$/u.test(word)||!Number.isInteger(capacity)||capacity<1||capacity>384)throw invalid();
    const result=lookup(word);if(!result||!statusValid(result.status))throw invalid();
    if(result.status<0)return{status:result.status===MISS?1:result.status,phones:''};
    if(!Array.isArray(result.outputs)||result.outputs.length>512)throw invalid();
    if(!result.outputs.length)return{status:1,phones:''};
    // 原175a50只请求候选0；其余候选不参与选择，保留空指针与空字符串差别。
    const first=result.outputs[0];if(!first||!statusValid(first.status??0))throw invalid();
    if((first.status??0)<0)return{status:first.status,phones:''};
    if(first.phones===null)return{status:1,phones:''};
    if(typeof first.phones!=='string'||first.phones.length>384||first.phones.includes('\0'))throw invalid();
    return{status:0,phones:first.phones.slice(0,capacity-1)};
  }});
}
export function loadNativeCompoundFragment(directory){
  const lexicon=loadNativeLexicon(directory,'EnUS'),morphology=loadNativeEnglishMorphology(directory);
  if(!lexicon||!morphology)return null;
  return createNativeCompoundFragment({lookup(word){
    const candidates=lexicon.pronunciations(word);if(candidates.length)return{status:0,outputs:candidates};
    const derived=morphology.derive(word.toLowerCase());return{status:derived.status,outputs:derived.outputs};
  }});
}
