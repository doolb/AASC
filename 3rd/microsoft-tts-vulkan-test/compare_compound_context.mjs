/** 校验复合词提供器的隔离追踪与同次发音调用。 */
import {readReferenceCapture} from './reference_compare.mjs';
import {readCasePronunciationReference} from './case_pronunciation_reference.mjs';
import {readCompoundContextReference} from './compound_context_reference.mjs';
try{
  if(!process.argv[2])throw new Error('请提供同次参考目录');const directory=process.argv[2];readReferenceCapture(directory,{requireComplete:true});
  const refs=readCompoundContextReference(directory),calls=readCasePronunciationReference(directory).filter((event)=>event.call===1);
  if(refs.length!==calls.length||refs.some((ref,i)=>ref.text!==calls[i].text||ref.status!==calls[i].status||ref.methods[5]!==calls[i].auxiliary))throw new Error('复合词提供器调用不一致');
  console.log(JSON.stringify({calls:refs.length,matched:true,scope:'原复合词提供器入口及状态；独立分解器和生产验收未覆盖'}));
}catch(error){console.error(error.message);process.exitCode=1;}
