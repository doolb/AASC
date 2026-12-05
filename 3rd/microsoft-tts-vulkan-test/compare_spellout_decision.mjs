/** 对照原 199840 与独立拼读判定，不输出语言资源。 */
import path from 'node:path';import {fileURLToPath} from 'node:url';
import {readReferenceCapture} from './reference_compare.mjs';import {readSpelloutDecisionProbe,spelloutDecisionCases} from './spellout_decision_reference.mjs';
import {loadNativeSpellout,createNativeSpelloutDecision} from './native_spellout.mjs';
try{
  if(!process.argv[2])throw new Error('请提供隔离参考目录');const directory=path.resolve(process.argv[2]);readReferenceCapture(directory,{requireComplete:true});
  const models=path.resolve(process.argv[3]||path.join(path.dirname(fileURLToPath(import.meta.url)),'../tts-server/models/extracted'));
  const spell=loadNativeSpellout(models);if(!spell)throw new Error('缺少原拼读资源');
  const reference=readSpelloutDecisionProbe(directory),decision=createNativeSpelloutDecision(spell),inputs=[...spelloutDecisionCases()];
  if(inputs.length!==reference.length)throw new Error('拼读判定样本数量不一致');
  for(let i=0;i<inputs.length;i++)if(Number(decision.shouldSpell(inputs[i]))!==reference[i])throw new Error(`原拼读判定不一致：样本 ${i}`);
  console.log(JSON.stringify({cases:inputs.length,matched:true,scope:'5–127 字符受限 ASCII 大写判定，不代表完整发音或服务验收'}));
}catch(error){console.error(error.message);process.exitCode=1;}
