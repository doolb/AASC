/** 原21c340入口、短段合并和最终验证，当前仅覆盖有界ASCII英文。 */
import { loadNativeCompoundCandidate } from './native_compound_candidate.mjs';
import { searchNativeCompound } from './native_compound_search.mjs';
export function createNativeCompoundSegment({search,lookup,score=null,minimum=3,maximumParts=2,minimumInput=6,maximumWord=16,threshold=0.97,smallWords=[]}) {
  const invalid=()=>new Error('原复合词分解输入或配置未覆盖');
  if(typeof search!=='function'||typeof lookup!=='function'||score&&typeof score!=='function'||![minimum,maximumParts,minimumInput,maximumWord].every(value=>Number.isInteger(value)&&value>0&&value<=127)||!Number.isFinite(threshold)||!Array.isArray(smallWords)||smallWords.length>128||smallWords.some(word=>typeof word!=='string'||!/^[A-Za-z]+$/u.test(word)))throw invalid();
  const small=new Set(smallWords.map(word=>word.toLowerCase()));
  return Object.freeze({
    segment(text) {
      if(typeof text!=='string'||text.length>127)throw invalid();
      const rejected={status:1,parts:[],queries:[]};
      if(!/^[A-Za-z]+$/u.test(text)||text.length<minimumInput||text.length>maximumWord*maximumParts||!(/^[A-Z]+$/u.test(text)||/^[A-Z]?[a-z]+$/u.test(text)))return rejected;
      const raw=search(text);
      if(!raw||raw.status!==0||!Array.isArray(raw.parts)||!raw.parts.length||raw.parts.length>128||raw.parts.some(part=>typeof part!=='string'||!part.length)||raw.parts.join('')!==text)throw invalid();
      const parts=[...raw.parts],queries=raw.queries||[];
      // 合并后继续检查同一节点，匹配原链删除后继节点的行为。
      for(let index=0;index+1<parts.length;) {
        if(parts[index].length>=minimum&&parts[index+1].length>=minimum){index++;continue;}
        parts.splice(index,2,parts[index]+parts[index+1]);
      }
      const failed=()=>({status:1,parts:[],queries});
      if(parts.length===1||parts.length>maximumParts||parts.some(part=>part.length<2||part.length<3&&!/^[A-Z]+$/u.test(part)&&!small.has(part.toLowerCase())))return failed();
      for(const part of parts) {
        if(part.length>maximumWord)return failed();
        const found=lookup(part);if(!found||!Number.isInteger(found.status))throw invalid();if(found.status!==0)return failed();
        if(score) {
          const result=score(part.toLowerCase());if(!result||!Number.isInteger(result.status)||result.status===0&&!Number.isFinite(result.score))throw invalid();
          // 原最终验证使用“大于”，与候选检查的严格“小于”门限不同。
          if(result.status!==0||result.score>threshold)return failed();
        }
      }
      return {status:0,parts,queries};
    }
  });
}
export function loadNativeCompoundSegment(directory) {
  const candidate=loadNativeCompoundCandidate(directory);if(!candidate)return null;
  return createNativeCompoundSegment({search:text=>searchNativeCompound(text,{check:(...args)=>candidate.check(...args)}),lookup:candidate.lookup,score:candidate.score});
}
