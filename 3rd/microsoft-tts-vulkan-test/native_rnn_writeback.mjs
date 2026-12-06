/** 原12cce0：优先从词典选择等价发音，精确MISS才直接使用RNN结果。 */
import {expandNativePronunciations} from './native_lexicon.mjs';
const invalid=()=>new Error('原RNN发音回填输入无效或未覆盖');
const MISS=0x80048017;
const validateIds=ids=>{if(!Array.isArray(ids)||ids.length>384||ids.some(id=>!Number.isInteger(id)||id<1||id>65535))throw invalid();};
export function writeNativeRnnPronunciation(modelIds,initial,query,comparator){
  validateIds(modelIds);
  if(!initial||!Number.isInteger(initial.source)||initial.source<0||initial.source>29||!query||!Number.isInteger(query.status)||query.status< -0x80000000||query.status>0xffffffff||!comparator||typeof comparator.matches!=='function')throw invalid();
  validateIds(initial.ids);const status=query.status>>>0,comparisons=[];
  const result={status:0,source:initial.source,ids:[...initial.ids],written:false,candidateIndex:null,fallback:false,modelIds:[...modelIds],comparisons};
  const write=ids=>{if(initial.source!==20){result.source=21;result.ids=[...ids];result.written=true;}};
  if(status===MISS){if(query.candidates!==null)throw invalid();result.fallback=true;write(modelIds);return result;}
  if(status&0x80000000){if(query.candidates!==null)throw invalid();result.status=status;return result;}
  if(!Array.isArray(query.candidates)||query.candidates.length>512)throw invalid();
  for(let index=0;index<query.candidates.length;index++){
    const ids=query.candidates[index];validateIds(ids);const matched=comparator.matches(modelIds,ids);
    comparisons.push({index,matched,ids:[...ids]});if(matched){result.candidateIndex=index;write(ids);break;}
  }
  return result;
}
export function createNativeRnnPronunciationWriter({lexicon,converter,comparator}={}){
  if(!lexicon||typeof lexicon.lookup!=='function'||typeof lexicon.attributeGroup!=='function'||!converter||typeof converter.convert!=='function'||!comparator||typeof comparator.matches!=='function')throw invalid();
  return (word,label,initial)=>{
    if(!word||typeof word.text!=='string'||!word.text.length||word.text.length>127||word.language!==2052||word.kind!==0||word.scope||(word.attribute??null)!==null||typeof label!=='string'||!label.length)throw invalid();
    const converted=converter.convert(label,384);
    if(!converted||converted.status!==0||converted.truncated||!converted.ids.length)throw invalid();
    const records=lexicon.lookup(word.text),query=records===null?{status:MISS,candidates:null}:{status:0,candidates:expandNativePronunciations(records,lexicon.attributeGroup).map(entry=>Array.from({length:entry.phones.length},(_,i)=>entry.phones.charCodeAt(i)))};
    return writeNativeRnnPronunciation(converted.ids,initial,query,comparator);
  };
}
