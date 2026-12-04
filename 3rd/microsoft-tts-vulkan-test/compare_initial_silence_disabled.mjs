/** 人工关闭原配置第八项，单独验证首静音候选；不代表自然合成。 */
import path from 'node:path';
import {readReferenceCapture} from './reference_compare.mjs';
import {readInitialSilenceReference} from './initial_silence_reference.mjs';
import {selectNativeInitialSilence} from './native_initial_silence.mjs';
try {
  if(!process.argv[2])throw new Error('请提供隔离参考目录');
  const directory=path.resolve(process.argv[2]);readReferenceCapture(directory,{requireComplete:true});
  const stages=readInitialSilenceReference(directory),stage=stages[0];
  if(!stage||stage.status<0||stage.mode!==1||stage.original7===0||stage.config.values[7]!==0)throw new Error('首调用不是有效的配置关闭人工参考');
  const index=selectNativeInitialSilence(stage.before,stage.config,stage.aux,{ready:stage.ready,pending:stage.pending});
  const project=(words)=>words.map(({id,kind,text})=>({id,kind,text}));
  if(index!==null||JSON.stringify(project(stage.before))!==JSON.stringify(project(stage.after)))throw new Error('配置关闭时首调用词链不一致');
  console.log(JSON.stringify({words:stage.before.length,inserted:0,matched:true,scope:'人工关闭原配置第八项的隔离参考'}));
}catch(error){console.error(error.message);process.exitCode=1;}
