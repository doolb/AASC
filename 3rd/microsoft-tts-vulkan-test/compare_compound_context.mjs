/** 校验复合词提供器的隔离追踪与同次发音调用。 */
import {readReferenceCapture} from './reference_compare.mjs';
import {readCasePronunciationReference} from './case_pronunciation_reference.mjs';
import {readCompoundContextReference} from './compound_context_reference.mjs';
import {readCompoundSegmentReference} from './compound_segment_reference.mjs';
import {readCompoundCandidateReference} from './compound_candidate_reference.mjs';
import {readCompoundScoreReference} from './compound_score_reference.mjs';
try{
  if(!process.argv[2])throw new Error('请提供同次参考目录');const directory=process.argv[2];readReferenceCapture(directory,{requireComplete:true});
  const refs=readCompoundContextReference(directory),calls=readCasePronunciationReference(directory).filter((event)=>event.call===1);
  if(refs.length!==calls.length||refs.some((ref,i)=>ref.text!==calls[i].text||ref.status!==calls[i].status||ref.methods[5]!==calls[i].auxiliary))throw new Error('复合词提供器调用不一致');
  const segments=readCompoundSegmentReference(directory),events=readCasePronunciationReference(directory).filter((event)=>event.call===7&&event.caller===0x21ac41&&event.flags===1&&event.status===0);
  if(segments.length!==refs.length||segments.some((segment,i)=>segment.text!==refs[i].text||segment.status!==refs[i].status))throw new Error('原复合词分解状态不一致');
  const parts=segments.flatMap((segment)=>segment.parts);if(parts.length!==events.length||parts.some((part,i)=>part!==events[i].text))throw new Error('原复合词片段与发音调用不一致');
  const candidates=readCompoundCandidateReference(directory);if(candidates.some((candidate)=>!segments.some((segment)=>segment.text.includes(candidate.text))))throw new Error('原候选不属于同次输入');
  const scores=readCompoundScoreReference(directory);if(scores.some((score)=>!segments.some((segment)=>segment.text.toLowerCase().includes(score.text.toLowerCase()))))throw new Error('原评分查询不属于同次输入');
  console.log(JSON.stringify({calls:refs.length,parts:parts.length,candidates:candidates.length,scores:scores.length,matched:true,scope:'原复合词提供器、片段、候选及评分；独立分解器及生产验收未覆盖'}));
}catch(error){console.error(error.message);process.exitCode=1;}
