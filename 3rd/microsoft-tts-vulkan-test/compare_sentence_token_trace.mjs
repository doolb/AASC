/** 检查原人工词元追踪完整性；不声称词元已独立复刻。 */
import path from 'node:path';
import {readReferenceCapture} from './reference_compare.mjs';
import {readSentenceBreakReference} from './sentence_break_reference.mjs';
import {readSentenceTokenReference} from './sentence_token_reference.mjs';
try{
  if(!process.argv[2])throw new Error('请提供隔离参考目录');const directory=path.resolve(process.argv[2]);readReferenceCapture(directory,{requireComplete:true});
  const words=readSentenceBreakReference(directory),groups=readSentenceTokenReference(directory),events=groups.reduce((count,group)=>count+group.length,0);
  if(words.length!==groups.length)throw new Error('原句子参考样本数量不一致');
  console.log(JSON.stringify({samples:groups.length,events,matched:true,scope:'原人工词元追踪完整性；词元状态机尚未独立复刻'}));
}catch(error){console.error(error.message);process.exitCode=1;}
