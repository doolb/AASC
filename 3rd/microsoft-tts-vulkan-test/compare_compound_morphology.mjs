/** 用同次原词根尝试和最终候选核验独立词形状态机。 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readReferenceCapture } from './reference_compare.mjs';
import { readCompoundCandidateReference } from './compound_candidate_reference.mjs';
import { loadNativeEnglishMorphology } from './native_english_morphology.mjs';
try {
  if(!process.argv[2])throw new Error('请提供同次完整词形参考');
  readReferenceCapture(process.argv[2],{requireComplete:true});
  const project=path.dirname(fileURLToPath(import.meta.url)),native=loadNativeEnglishMorphology(path.resolve(project,'../tts-server/models/extracted'));
  if(!native)throw new Error('缺少独立词形资源');
  let calls=0,queries=0,successes=0,outputs=0;
  for(const candidate of readCompoundCandidateReference(process.argv[2])) {
    if(!candidate.lookups)throw new Error('缺少原词形事件');
    for(let index=0;index<candidate.lookups.length;index++) {
      const event=candidate.lookups[index];if(event.method!==7)continue;
      const expectedQueries=[],expectedOutputs=[];let expectedKinds=null;
      for(let next=index+1;next<candidate.lookups.length&&candidate.lookups[next].method!==7;next++) {
        const item=candidate.lookups[next];
        if(item.method===2)expectedQueries.push({word:item.text,status:item.status});
        if(item.method===8)expectedOutputs.push({phones:item.text,attribute:item.status});
        if(item.method===11){if(expectedKinds)throw new Error('原词形多次应用未覆盖');expectedKinds=[...item.text].map(ch=>ch.charCodeAt(0)-1);}
      }
      const actual=native.derive(event.text);
      if(actual.status!==event.status||JSON.stringify(actual.queries)!==JSON.stringify(expectedQueries)||JSON.stringify(actual.outputs)!==JSON.stringify(expectedOutputs)||expectedKinds&&JSON.stringify(actual.kinds)!==JSON.stringify(expectedKinds))throw new Error('独立词形状态、查询顺序或输出与原版不一致');
      calls++;queries+=expectedQueries.length;successes+=Number(event.status>=0);outputs+=expectedOutputs.length;
    }
  }
  if(!calls)throw new Error('没有同次原词形调用');
  console.log(JSON.stringify({calls,queries,successes,outputs,matched:true,scope:'有界英语词形组件；外层复合词搜索和文本链未覆盖'}));
}catch(error){console.error(error.message);process.exitCode=1;}
