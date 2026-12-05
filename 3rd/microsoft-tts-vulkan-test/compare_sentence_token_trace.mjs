/** 检查原人工词元追踪完整性；不声称词元已独立复刻。 */
import path from 'node:path';import {fileURLToPath} from 'node:url';
import {readReferenceCapture} from './reference_compare.mjs';
import {readSentenceBreakReference} from './sentence_break_reference.mjs';
import {readSentenceTokenReference} from './sentence_token_reference.mjs';
import {buildSentenceBreakSamples} from './sentence_break_samples.mjs';
import {projectNativeSentenceToken} from './native_sentence_token.mjs';
import {loadNativeSentenceSpecialResource,hashNativeSentenceSpecialEntries} from './native_sentence_special_resource.mjs';
import {readSentenceSpecialModelReference} from './sentence_special_model_reference.mjs';
try{
  if(!process.argv[2])throw new Error('请提供隔离参考目录');const directory=path.resolve(process.argv[2]);readReferenceCapture(directory,{requireComplete:true});
  const words=readSentenceBreakReference(directory),groups=readSentenceTokenReference(directory),events=groups.reduce((count,group)=>count+group.length,0);
  if(words.length!==groups.length)throw new Error('原句子参考样本数量不一致');
  const reference=readSentenceSpecialModelReference(directory),special=loadNativeSentenceSpecialResource(path.resolve(process.argv[3]||path.join(path.dirname(fileURLToPath(import.meta.url)),'../tts-server/models/extracted')));
  if(!special||hashNativeSentenceSpecialEntries(special.entries)!==reference.hash1||hashNativeSentenceSpecialEntries(special.alternatives)!==reference.hash2)throw new Error('原语言特殊词表摘要不一致');
  const samples=buildSentenceBreakSamples();let compared=0,uncovered=0;
  for(let i=0;i<groups.length;i++)for(const event of groups[i]){
    const text=samples[i].slice(event.offset,event.offset+event.available);let actual;
    try{actual=projectNativeSentenceToken(text,event.before,{mode:event.mode,special});}
    catch(error){if(error.code==='NATIVE_SENTENCE_TOKEN_UNCOVERED'){uncovered++;continue;}throw error;}
    const {status,type,start,length,attribute,flags,end}=event;
    if(JSON.stringify(actual)!==JSON.stringify({status,type,start,length,attribute,flags,end}))throw new Error(`原句子词元不一致：样本 ${i}`);
    compared++;
  }
  console.log(JSON.stringify({samples:groups.length,events,compared,uncovered,matched:true,scope:'受限中英表情、受限汉字连续串及末尾边界、受限ASCII字母数字、空白后词和空白词元、末尾标点与EOF；其余词元及完整句界状态机未覆盖'}));
}catch(error){console.error(error.message);process.exitCode=1;}
