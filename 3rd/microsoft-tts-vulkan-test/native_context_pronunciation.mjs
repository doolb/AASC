/** 默认中文普通词的FCS之后RNN/CRF覆盖；未覆盖词属性和提供器明确拒绝。 */
import {predictNativeCrfWord,writeNativeCrfPronunciation} from './native_crf_decode.mjs';
const invalid=()=>new Error('中文上下文模型发音输入无效或未覆盖');
export function createNativeContextPronunciation({models,rnnThresholds,converter,rnnCandidates,rnnWriteback}={}){
  if(!(models instanceof Map)||!(rnnThresholds instanceof Map)||!converter||typeof converter.convert!=='function')throw invalid();
  return Object.freeze({prepare(words,initial){
    if(!Array.isArray(words)||!Array.isArray(initial)||words.length!==initial.length||!words.length||words.length>1024)throw invalid();
    const text=words.map(word=>word.text);
    let candidates=null;
    return initial.map((entry,index)=>{
      const word=words[index];if(!entry||entry.word!==word.text||entry.tag!==word.tag||word.language!==2052||![0,1].includes(word.kind)||word.normalSkip!==0||word.sourceSpanNodes!==0||entry.phones!==null&&typeof entry.phones!=='string')throw invalid();
      if(word.kind!==0)return Object.freeze({...entry,model:null});
      const threshold=rnnThresholds.get(word.text),model=models.get(word.text);
      // 原12b650..12b67c按正阈值存在性阻止普通CRF，不以RNN是否实际改写决定后备。
      if(threshold!==undefined&&(!Number.isFinite(threshold)||threshold<=0||threshold>1))throw invalid();
      if(entry.source===13)return Object.freeze({...entry,model:null});
      if(threshold!==undefined){
        if(typeof rnnCandidates!=='function')throw invalid();
        candidates??=rnnCandidates(words);
        if(!Array.isArray(candidates)||candidates.length!==words.length)throw invalid();
        const prediction=candidates[index];
        if(!prediction||typeof prediction.label!=='string'||!prediction.label.length||!Number.isFinite(prediction.confidence)||prediction.confidence<0||prediction.confidence>1||prediction.text!==null&&typeof prediction.text!=='string')throw invalid();
        const model={kind:'rnn',status:1,label:prediction.label,confidence:prediction.confidence};
        if(prediction.text===null)return Object.freeze({...entry,model:Object.freeze(model)});
        if(typeof rnnWriteback!=='function')throw Object.assign(new Error('原多音字RNN回填提供器未覆盖'),{code:'NATIVE_POLYPHONY_WRITEBACK_UNCOVERED'});
        const ids=entry.phones?Array.from({length:entry.phones.length},(_,at)=>entry.phones.charCodeAt(at)):[],written=rnnWriteback(word,prediction.text,{source:entry.source??1,ids});
        if(!written||written.status!==0||!Array.isArray(written.ids)||typeof written.written!=='boolean')throw invalid();
        return Object.freeze({...entry,phones:String.fromCharCode(...written.ids),source:written.written?21:entry.source,
          model:Object.freeze({...model,status:written.status,written:written.written,candidateIndex:written.candidateIndex,fallback:written.fallback,modelIds:written.modelIds,comparisons:written.comparisons})});
      }
      if(!model)return Object.freeze({...entry,model:null});
      if(![null,16].includes(entry.source)||word.scope)throw invalid();
      const prediction=predictNativeCrfWord(model,text,index),ids=entry.phones?[...entry.phones].map(unit=>unit.charCodeAt(0)):[];
      const written=writeNativeCrfPronunciation(prediction,{source:entry.source??1,ids},converter);
      if(written.status<0||written.status>1||written.truncated)throw invalid();
      return Object.freeze({...entry,phones:String.fromCharCode(...written.ids),source:written.source===22?22:entry.source,
        model:Object.freeze({kind:'crf',index:prediction.index,confidence:prediction.confidence,status:written.status})});
    });
  }});
}
