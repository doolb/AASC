/** 原21d31c候选缓存与评分；受限配置，不执行外层搜索。 */
import { loadNativeLexicon } from './native_lexicon.mjs';
import { loadNativeEnglishMorphology } from './native_english_morphology.mjs';
import { loadNativeCompoundScores } from './native_compound_scores.mjs';
const invalid=()=>new Error('原复合词候选输入或配置未覆盖');
export function createNativeCompoundCandidate({lookup,scores=null,maximum=16,minimum=3,threshold=0.97,excluded=[],suffixes=[[],[]]}) {
  if(typeof lookup!=='function'||scores&&typeof scores.lookup!=='function'||!Number.isInteger(maximum)||maximum<1||maximum>127||!Number.isInteger(minimum)||minimum<1||minimum>127||!Number.isFinite(threshold)||!Array.isArray(excluded)||excluded.length>128||!Array.isArray(suffixes)||suffixes.length!==2)throw invalid();
  const ascii=value=>typeof value==='string'&&value.length>0&&value.length<=127&&/^[A-Za-z']+$/u.test(value);
  if(excluded.some(word=>!ascii(word)))throw invalid();const blocked=new Set(excluded.map(word=>word.toLowerCase()));
  const configured=suffixes.map(list=>{if(!Array.isArray(list)||list.length>128||list.some(word=>!ascii(word)))throw invalid();return [...list];});
  return Object.freeze({
    check(text,before=[0,0,0],mode=0,oldScore=0) {
      if(typeof text!=='string'||text.length>127||text.length&&!ascii(text)||!Array.isArray(before)||before.length!==3||before.some(value=>!Number.isInteger(value)||value<0||value>0xffffffff)||![0,1,2].includes(mode)||!Number.isFinite(oldScore))throw invalid();
      const after=[...before],queries=[],providers=[];let score=oldScore;
      const query=word=>{
        if(word.length>maximum)return 1;
        const result=lookup(word);
        if(!result||!Number.isInteger(result.status)||result.status<-2147483648||result.status>2147483647)throw invalid();
        queries.push({word,status:result.status});if(result.providers)providers.push(...result.providers);return result.status;
      };
      // 缓存只保存词法可用性；评分每次检查，不能把前次通过当作当前模式通过。
      if(after[2]===0) {
        after[2]=text.length?1:2;
        if(text.length&&!blocked.has(text.toLowerCase())) {
          const found=query(text);
          if(found===0)after[2]=2;
          if(found===1) {
            const trySuffix=index=>{
              if(text.length<minimum)return 1;
              for(const suffix of configured[index]) {
                if(suffix.length>text.length||!text.toLowerCase().endsWith(suffix.toLowerCase()))continue;
                const result=query(text.slice(0,-suffix.length));if(result<=0)return result;
              }
              return 1;
            };
            const second=trySuffix(1);if(second===0)after[1]=1;
            if(second>=0){if(trySuffix(0)===0)after[0]=1;if(after[0]||after[1])after[2]=3;}
          }
        }
      }
      let status=Number(after[2]===2||after[2]===3&&mode!==0&&after[mode===1?0:1]!==0);
      if(status&&scores) {
        const result=scores.lookup(text.toLowerCase());
        if(!result||!Number.isInteger(result.status)||result.status<-2147483648||result.status>2147483647||result.status===0&&!Number.isFinite(result.score))throw invalid();
        status=Number(result.status===0&&result.score<threshold);if(status)score=result.score;
      }
      return {status,after,score,queries,providers};
    }
  });
}
export function loadNativeCompoundCandidate(directory) {
  const lexicon=loadNativeLexicon(directory,'EnUS'),morphology=loadNativeEnglishMorphology(directory),scores=loadNativeCompoundScores(directory);
  if(!lexicon||!morphology||!scores)return null;
  const lookup=text=>{
    const word=text.toLowerCase(),found=lexicon.lookup(word)!==null,providers=[{method:0,text,status:found?0:-2147188713}];
    if(found)return{status:0,providers};
    const result=morphology.derive(word);providers.push({method:1,text,status:result.status>=0?0:result.status});
    return{status:result.status>=0?0:result.status===-2147188713?1:result.status,providers};
  };
  const scoring={lookup:text=>text?scores.lookup(text):{status:1,score:null}};
  return Object.freeze({...createNativeCompoundCandidate({lookup,scores:scoring}),lookup,score:scoring.lookup});
}
