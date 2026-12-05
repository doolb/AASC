/** 同次核验独立最终分解状态、片段及完整搜索候选序列。 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readReferenceCapture } from './reference_compare.mjs';
import { readCompoundContextReference } from './compound_context_reference.mjs';
import { readCompoundSegmentReference } from './compound_segment_reference.mjs';
import { readCompoundCandidateReference } from './compound_candidate_reference.mjs';
import { loadNativeCompoundSegment } from './native_compound_segment.mjs';
try {
  if(!process.argv[2])throw new Error('请提供同次最终分解参考');readReferenceCapture(process.argv[2],{requireComplete:true});
  const contexts=readCompoundContextReference(process.argv[2]),segments=readCompoundSegmentReference(process.argv[2]),candidates=readCompoundCandidateReference(process.argv[2]);
  if(contexts.length!==1||segments.length!==1||contexts[0].text!==segments[0].text||contexts[0].methods[0]!==0x1d6250||contexts[0].methods[3]!==0x21c340||candidates.some(item=>item.language!==1033||item.maximum!==16||item.threshold!==0.97))throw new Error('原分解入口或配置未覆盖');
  const native=loadNativeCompoundSegment(path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../tts-server/models/extracted'));
  if(!native)throw new Error('缺少独立分解资源');const actual=native.segment(segments[0].text);
  if(actual.status!==segments[0].status||JSON.stringify(actual.parts)!==JSON.stringify(segments[0].parts)||actual.queries.length!==candidates.length)throw new Error('独立最终分解状态、片段或查询数量与原版不一致');
  for(let index=0;index<candidates.length;index++) {
    const value=actual.queries[index],reference=candidates[index];
    if(value.text!==reference.text||value.mode!==reference.mode||value.status!==reference.status||JSON.stringify(value.before)!==JSON.stringify(reference.before)||JSON.stringify(value.after)!==JSON.stringify(reference.after)||!Object.is(value.score,reference.score))throw new Error('独立最终分解候选序列与原版不一致');
  }
  console.log(JSON.stringify({calls:candidates.length,status:actual.status,parts:actual.parts.length,matched:true,scope:'有界ASCII默认EnUS分解；最终发音与文本链未验收'}));
}catch(error){console.error(error.message);process.exitCode=1;}
