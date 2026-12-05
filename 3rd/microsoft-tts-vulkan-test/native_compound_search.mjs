/** 原21c900有界搜索，只产生原始片段；入口/后处理和最终发音另行恢复。 */
import { selectNativeCompoundSplit } from './native_compound_split.mjs';
import { loadNativeCompoundCandidate } from './native_compound_candidate.mjs';
export function searchNativeCompound(text,{check,minimum=3,maximumLongParts=2,scoring=true}={}) {
  const invalid=()=>new Error('原复合词搜索输入或边界未覆盖');
  if(typeof text!=='string'||!text.length||text.length>127||!/^[A-Za-z']+$/u.test(text)||typeof check!=='function'||!Number.isInteger(minimum)||minimum<1||minimum>127||!Number.isInteger(maximumLongParts)||maximumLongParts<0||maximumLongParts>127||typeof scoring!=='boolean')throw invalid();
  const records=Array.from({length:text.length},(_,index)=>({left:{start:0,length:text.length-index-1,before:[0,0,0],score:0},right:{start:text.length-index-1,length:index+1,before:[0,0,0],score:0}}));
  const parts=[],pending=[],queries=[];let low=0,high=text.length-1,longParts=0,done=false;
  const slice=record=>text.slice(record.start,record.start+record.length);
  const ask=(record,mode)=>{
    if(queries.length>=8192)throw invalid();const word=slice(record),before=[...record.before],oldScore=record.score;
    const result=check(word,before,mode,oldScore);
    if(!result||![0,1].includes(result.status)||!Array.isArray(result.after)||result.after.length!==3||result.after.some(value=>!Number.isInteger(value)||value<0||value>0xffffffff)||!Number.isFinite(result.score))throw invalid();
    record.before=[...result.after];record.score=result.score;queries.push({text:word,before,mode,oldScore,...result});return result.status;
  };
  const emit=(record,postponed=false)=>{
    if(!record.length||parts.length+pending.length>=128)throw invalid();
    const word=slice(record);if(postponed)pending.unshift(word);else parts.push(word);
    longParts+=Number(record.length>=minimum);
  };
  const reset=record=>{record.before=[0,0,0];};
  for(let step=0;!done;step++) {
    if(step>=256||low<0||high<low||high>=records.length)throw invalid();
    const whole=records[high];
    if(!whole.left.length&&(ask(whole.right,0)||ask(whole.right,2))) {emit(whole.right);done=true;continue;}
    const split=selectNativeCompoundSplit(records,low,high,{minimum,scoring,check:(record,mode)=>ask(record,mode)});
    if(split.found) {
      low=split.low;high=split.high;emit(records[low].left);emit(records[low].right);done=true;continue;
    }
    let peeled=null;
    for(let index=high-1;index>=low;index--) {
      const record=records[index].right;if(!record.length||!ask(record,1))continue;
      peeled={...record};low=index+1;
      // 原右侧收缩保留原指针和评分，只减少长度并使词法缓存失效。
      for(let next=low;next<=high;next++){records[next].right.length-=peeled.length;reset(records[next].right);}
      emit(peeled,true);break;
    }
    if(!peeled) {
      for(let index=low;index<high;index++) {
        const record=records[index].left;if(!ask(record,2))continue;
        peeled={...record};high=index;
        for(let next=low;next<=high;next++){records[next].left.length-=peeled.length;records[next].left.start+=peeled.length;reset(records[next].left);}
        emit(peeled);break;
      }
    }
    if(!peeled) {
      const record=records[low];emit({...record.left,length:record.left.length+record.right.length},true);done=true;continue;
    }
    if(longParts>maximumLongParts) {
      const record=records[low];emit({...record.left,length:record.left.length+record.right.length});done=true;
    }
  }
  return {status:0,parts:[...parts,...pending],queries};
}
export function loadNativeCompoundSearch(directory) {
  const candidate=loadNativeCompoundCandidate(directory);if(!candidate)return null;
  return Object.freeze({search:text=>searchNativeCompound(text,{check:(...args)=>candidate.check(...args)})});
}
