/** 同次核验独立搜索产生的完整候选序列；外层片段后处理另行验收。 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readReferenceCapture } from './reference_compare.mjs';
import { readCompoundContextReference } from './compound_context_reference.mjs';
import { readCompoundCandidateReference } from './compound_candidate_reference.mjs';
import { loadNativeCompoundSearch } from './native_compound_search.mjs';
try {
  if(!process.argv[2])throw new Error('请提供同次搜索参考');readReferenceCapture(process.argv[2],{requireComplete:true});
  const contexts=readCompoundContextReference(process.argv[2]),expected=readCompoundCandidateReference(process.argv[2]);
  if(contexts.length!==1||!expected.length||contexts[0].methods[0]!==0x1d6250||contexts[0].methods[7]!==0x21c900||expected.some(item=>item.language!==1033||item.maximum!==16||item.threshold!==0.97))throw new Error('原搜索入口或配置未覆盖');
  const native=loadNativeCompoundSearch(path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../tts-server/models/extracted'));
  if(!native)throw new Error('缺少独立搜索资源');const actual=native.search(contexts[0].text);
  if(actual.queries.length!==expected.length)throw new Error('独立搜索候选次数与原版不一致');
  for(let index=0;index<expected.length;index++) {
    const value=actual.queries[index],reference=expected[index],providers=reference.lookups?.filter(event=>[0,1].includes(event.method)).map(({method,text,status})=>({method,text,status}));
    if(value.text!==reference.text||value.mode!==reference.mode||value.status!==reference.status||JSON.stringify(value.before)!==JSON.stringify(reference.before)||JSON.stringify(value.after)!==JSON.stringify(reference.after)||!Object.is(value.score,reference.score)||JSON.stringify(value.providers)!==JSON.stringify(providers))throw new Error('独立搜索候选次序、缓存、评分或提供器与原版不一致');
  }
  console.log(JSON.stringify({calls:actual.queries.length,rawParts:actual.parts.length,matched:true,scope:'独立搜索候选完整次序；最终片段后处理和发音未验收'}));
}catch(error){console.error(error.message);process.exitCode=1;}
