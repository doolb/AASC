/** 核验原候选返回、缓存、评分和逐提供器顺序；不代替外层搜索。 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readReferenceCapture } from './reference_compare.mjs';
import { readCompoundContextReference } from './compound_context_reference.mjs';
import { readCompoundCandidateReference } from './compound_candidate_reference.mjs';
import { loadNativeCompoundCandidate } from './native_compound_candidate.mjs';
try {
  if(!process.argv[2])throw new Error('请提供同次候选参考');readReferenceCapture(process.argv[2],{requireComplete:true});
  const contexts=readCompoundContextReference(process.argv[2]);
  const methods=[0x1d6250,0x21a650,0x3090,0x21c340,0x21c180,0x21c420,0x21c080,0x21c900,0x21a800,0x21a6f0,0x21a9a0,0x21c800,0x21a7a0];
  if(contexts.some(context=>context.methods.some((value,index)=>value!==methods[index])))throw new Error('未知原搜索配置');
  const native=loadNativeCompoundCandidate(path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../tts-server/models/extracted'));
  if(!native)throw new Error('缺少独立候选资源');let calls=0,queries=0,scored=0,cached=0;
  for(const candidate of readCompoundCandidateReference(process.argv[2])) {
    if(candidate.language!==1033||candidate.maximum!==16||candidate.threshold!==0.97||!candidate.lookups)throw new Error('原候选配置未覆盖');
    const actual=native.check(candidate.text,candidate.before,candidate.mode),expectedProviders=candidate.lookups.filter(event=>[0,1].includes(event.method)).map(({method,text,status})=>({method,text,status}));
    if(actual.status!==candidate.status||JSON.stringify(actual.after)!==JSON.stringify(candidate.after)||!Object.is(actual.score,candidate.score)||JSON.stringify(actual.providers)!==JSON.stringify(expectedProviders))throw new Error('独立候选状态、评分或提供器顺序与原版不一致');
    calls++;queries+=actual.providers.length;scored+=Number(actual.status===1);cached+=Number(candidate.before[2]!==0);
  }
  if(!calls)throw new Error('没有同次原候选调用');
  console.log(JSON.stringify({calls,queries,scored,cached,matched:true,scope:'受限EnUS候选组件；外层搜索及文本链未覆盖'}));
}catch(error){console.error(error.message);process.exitCode=1;}
