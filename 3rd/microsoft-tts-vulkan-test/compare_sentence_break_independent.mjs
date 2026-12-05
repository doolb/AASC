/** 比较独立生成的受限扫描状态与隔离原对象；不导出模型资源。 */
import path from 'node:path';import {fileURLToPath} from 'node:url';
import {readReferenceCapture} from './reference_compare.mjs';import {readSentenceBreakReference} from './sentence_break_reference.mjs';
import {readSentenceSpecialModelReference} from './sentence_special_model_reference.mjs';import {buildSentenceBreakSamples} from './sentence_break_samples.mjs';
import {loadNativeSentenceSpecialResource,hashNativeSentenceSpecialEntries} from './native_sentence_special_resource.mjs';import {projectNativeSingleWordBreak,projectNativePlainWordsBreak,projectNativeHanTerminalBreak} from './native_sentence_break.mjs';
try{
  if(!process.argv[2])throw new Error('请提供隔离参考目录');const directory=path.resolve(process.argv[2]);readReferenceCapture(directory,{requireComplete:true});
  const reference=readSentenceBreakReference(directory),modelReference=readSentenceSpecialModelReference(directory),special=loadNativeSentenceSpecialResource(path.resolve(process.argv[3]||path.join(path.dirname(fileURLToPath(import.meta.url)),'../tts-server/models/extracted')));
  if(!special||hashNativeSentenceSpecialEntries(special.entries)!==modelReference.hash1||hashNativeSentenceSpecialEntries(special.alternatives)!==modelReference.hash2)throw new Error('原语言特殊词表摘要不一致');
  const samples=buildSentenceBreakSamples();let compared=0,uncovered=0,multiword=0,hanPair=0,terminal=0;
  for(let i=0;i<samples.length;i++){
    let actual;try{actual=projectNativeSingleWordBreak(samples[i],{special});}catch(error){
      if(error.code!=='NATIVE_SENTENCE_BREAK_UNCOVERED')throw error;
      try{actual=projectNativePlainWordsBreak(samples[i],{special});multiword++;if(/[\u4e00-\u9fa5]/u.test(samples[i]))hanPair++;}catch(next){if(next.code!=='NATIVE_SENTENCE_BREAK_UNCOVERED')throw next;try{actual=projectNativeHanTerminalBreak(samples[i],{special});terminal++;}catch(last){if(last.code==='NATIVE_SENTENCE_BREAK_UNCOVERED'){uncovered++;continue;}throw last;}}
    }
    const original=reference[i];for(const key of ['scannerOffset','flag310','flag314','status','length','flag'])if(actual[key]!==original[key])throw new Error(`独立扫描状态不一致：样本 ${i}`);
    compared++;
  }
  console.log(JSON.stringify({samples:samples.length,compared,multiword,hanPair,terminal,uncovered,matched:true,scope:'单普通词、受限多词及中文终止标点的独立扫描；其他词元、标点和长段未覆盖'}));
}catch(error){console.error(error.message);process.exitCode=1;}
