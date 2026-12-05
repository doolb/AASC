/** 同次比较原评分查询与独立资源查询，不输出评分或资源。 */
import path from 'node:path';import {fileURLToPath} from 'node:url';
import {readReferenceCapture} from './reference_compare.mjs';import {readCompoundScoreReference} from './compound_score_reference.mjs';import {readCompoundCandidateReference} from './compound_candidate_reference.mjs';import {loadNativeCompoundScores,passesNativeCompoundScore} from './native_compound_scores.mjs';
try{
  if(!process.argv[2])throw new Error('请提供隔离参考目录');const dir=path.resolve(process.argv[2]);readReferenceCapture(dir,{requireComplete:true});
  const models=path.resolve(process.argv[3]||path.join(path.dirname(fileURLToPath(import.meta.url)),'../tts-server/models/extracted'));
  const original=readCompoundScoreReference(dir),scores=loadNativeCompoundScores(models);if(!scores||!original.length)throw new Error('缺少评分资源或原查询');
  for(const item of original){const result=scores.lookup(item.text);if(result.status!==item.status||!Object.is(result.score,item.score))throw new Error('原复合词评分查询不一致');}
  const candidates=readCompoundCandidateReference(dir),candidateQueries=original.filter((item)=>item.caller===0x21d635);let gated=0;
  for(const item of candidates){
    const relevant=candidateQueries.filter((query)=>query.text===item.text.toLowerCase());if(!relevant.length)continue;
    if(relevant.some((query)=>query.status!==relevant[0].status||!Object.is(query.score,relevant[0].score)))throw new Error('同词原评分不一致');
    const result=scores.lookup(item.text.toLowerCase()),passed=passesNativeCompoundScore(result,item.threshold);
    if(item.status!==Number(passed)||passed&&!Object.is(item.score,result.score))throw new Error('原复合词候选评分门限不一致');gated++;
  }
  console.log(JSON.stringify({queries:original.length,gated,matched:true,scope:'受限小写复合词评分及已评分候选，不代表搜索或服务验收'}));
}catch(error){console.error(error.message);process.exitCode=1;}
