/** 已分词英文词典候选到中文词性；未涉及上下文或完整句子。 */
import {prepareNativePosCandidates} from './native_pos_definitions.mjs';
const invalid=()=>new Error('跨语言词性候选输入无效或未覆盖');
export function prepareNativeCrossPosCandidates(lexicon,word,sourceDefinitions,targetDefinitions,mapping){
  if(!targetDefinitions||typeof targetDefinitions.base!=='function'||!Number.isInteger(targetDefinitions.defaultTag)||!mapping||typeof mapping.convert!=='function')throw invalid();
  const source=prepareNativePosCandidates(lexicon,word,sourceDefinitions),variants=[...source.variants],candidates=[];
  for(let i=0;i<variants.length;i++){
    const result=mapping.convert(variants[i]);
    if(!result||!Number.isInteger(result.status)||result.status!==0||!Number.isInteger(result.value))throw invalid();
    variants[i]=result.value;
  }
  // 原 1ef984 先映射整个变体列表，再移除中文默认词性并对基础词性去重。
  for(let i=0;i<variants.length;){
    const value=variants[i];if(value===targetDefinitions.defaultTag){variants.splice(i,1);continue;}
    const base=targetDefinitions.base(value);if(!Number.isInteger(base)||base<0||base>65535)throw invalid();
    if(!candidates.includes(base))candidates.push(base);i++;
  }
  return {variants,candidates};
}
