/** 默认中文普通词的FCS之后CRF覆盖；RNN有效候选的整句回填未覆盖时明确拒绝。 */
import {predictNativeCrfWord,writeNativeCrfPronunciation} from './native_crf_decode.mjs';
const invalid=()=>new Error('中文上下文模型发音输入无效或未覆盖');
export function createNativeContextPronunciation({models,rnnThresholds,converter,rnnCandidates}={}){
  if(!(models instanceof Map)||!(rnnThresholds instanceof Map)||!converter||typeof converter.convert!=='function')throw invalid();
  return Object.freeze({prepare(words,initial){
    if(!Array.isArray(words)||!Array.isArray(initial)||words.length!==initial.length||!words.length||words.length>1024)throw invalid();
    const text=words.map(word=>word.text);
    let candidates=null;
    return initial.map((entry,index)=>{
      const word=words[index];if(!entry||entry.word!==word.text||entry.tag!==word.tag||word.language!==2052||word.kind!==0||word.normalSkip!==0||word.sourceSpanNodes!==0||entry.phones!==null&&typeof entry.phones!=='string')throw invalid();
      const threshold=rnnThresholds.get(word.text),model=models.get(word.text);
      // 原12b650..12b67c按正阈值存在性阻止普通CRF，不以RNN是否实际改写决定后备。
      if(threshold!==undefined&&(!Number.isFinite(threshold)||threshold<=0||threshold>1))throw invalid();
      if(entry.source===13)return Object.freeze({...entry,model:null});
      if(threshold!==undefined){
        if(typeof rnnCandidates!=='function')throw invalid();
        candidates??=rnnCandidates(words);
        if(!Array.isArray(candidates)||candidates.length!==words.length)throw invalid();
        if(candidates[index]!==null)throw Object.assign(new Error('原多音字RNN有效候选的整句回填未覆盖'),{code:'NATIVE_POLYPHONY_WRITEBACK_UNCOVERED'});
        return Object.freeze({...entry,model:Object.freeze({kind:'rnn',status:1})});
      }
      if(!model)return Object.freeze({...entry,model:null});
      if(entry.source!==null||word.scope)throw invalid();
      const prediction=predictNativeCrfWord(model,text,index),ids=entry.phones?[...entry.phones].map(unit=>unit.charCodeAt(0)):[];
      const written=writeNativeCrfPronunciation(prediction,{source:1,ids},converter);
      if(written.status<0||written.status>1||written.truncated)throw invalid();
      return Object.freeze({...entry,phones:String.fromCharCode(...written.ids),source:written.source===22?22:entry.source,
        model:Object.freeze({kind:'crf',index:prediction.index,confidence:prediction.confidence,status:written.status})});
    });
  }});
}
