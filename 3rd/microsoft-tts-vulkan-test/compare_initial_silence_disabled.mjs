/** 在隔离进程人工改变配置，单独验证首静音候选；不代表自然合成。 */
import path from 'node:path';
import {readReferenceCapture} from './reference_compare.mjs';
import {readInitialSilenceReference} from './initial_silence_reference.mjs';
import {selectNativeInitialSilence} from './native_initial_silence.mjs';
try {
  const zeroStart=process.argv[2]==='--zero-start',directoryArg=process.argv[zeroStart?3:2];
  if(!directoryArg)throw new Error('请提供隔离参考目录');
  const directory=path.resolve(directoryArg);readReferenceCapture(directory,{requireComplete:true});
  const stages=readInitialSilenceReference(directory),stage=stages[0];
  if(!stage||stage.status<0||stage.mode!==(zeroStart?2:1))throw new Error('首调用不是所需人工参考');
  if(zeroStart){
    const first=stage.before.find((word)=>word.skip===0&&word.pronPointer===1&&word.language!==0);
    if(!first||first.specialFlag!==1||stage.originalStart===0||stage.config.start!==0)throw new Error('首候选不满足零起始时长扰动范围');
  } else if(stage.original7===0||stage.config.values[7]!==0)throw new Error('首调用不是配置关闭参考');
  const next=stages[1];
  if(!next||next.mode!==0||next.config.start!==stage.originalStart||next.config.values[7]!==stage.original7)throw new Error('后续调用未确认配置恢复');
  const index=selectNativeInitialSilence(stage.before,stage.config,stage.aux,{ready:stage.ready,pending:stage.pending});
  const project=(words)=>words.map(({id,kind,text})=>({id,kind,text}));
  if(index!==null||JSON.stringify(project(stage.before))!==JSON.stringify(project(stage.after)))throw new Error('配置关闭时首调用词链不一致');
  console.log(JSON.stringify({words:stage.before.length,inserted:0,matched:true,scope:zeroStart?'人工置零起始时长的隔离参考':'人工关闭原配置第八项的隔离参考'}));
}catch(error){console.error(error.message);process.exitCode=1;}
