/** 全量专项双生命周期比较；独立scanner没有参考输入。 */
import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';
import {readReferenceCapture} from './reference_compare.mjs';
import {readSentenceLanguageReference,assertNativeSentenceLanguageResource} from './sentence_language_reference.mjs';
import {loadNativeSentenceLanguage} from './native_sentence_language.mjs';
import {buildSentenceScannerSamples} from './sentence_scanner_samples.mjs';
import {readSentenceScannerReference,readSentenceScannerStackReference} from './sentence_scanner_reference.mjs';
import {createNativeSentenceScanner} from './native_sentence_scanner.mjs';
try{
 if(!process.argv[2])throw new Error('请提供同次原参考目录');
 const directory=path.resolve(process.argv[2]),models=path.resolve(process.argv[3]||path.join(path.dirname(fileURLToPath(import.meta.url)),'../tts-server/models/extracted'));
 readReferenceCapture(directory,{requireComplete:true});const language=loadNativeSentenceLanguage(models);
 assertNativeSentenceLanguageResource(readSentenceLanguageReference(directory),language.special);
 const samples=buildSentenceScannerSamples(),reference=readSentenceScannerReference(directory,samples),stacks=readSentenceScannerStackReference(directory,samples.length),failures=[];
 for(let reset=0;reset<2;reset++){
  let observed=[];const scanner=createNativeSentenceScanner({...language,onState:state=>observed.push(state)});
  for(let index=0;index<samples.length;index++){
   if(reset)scanner.reset();
   try{
    observed=[];const actual=scanner.scan(samples[index]);if(JSON.stringify(actual)!==JSON.stringify(reference[reset][index]))failures.push({reset,index,text:samples[index],actual,expected:reference[reset][index]});
    if(JSON.stringify(observed)!==JSON.stringify(stacks[reset][index]))failures.push({reset,index,text:samples[index],observed,expectedStack:stacks[reset][index]});
   }
   catch(error){failures.push({reset,index,text:samples[index],error:error.message});}
  }
 }
 fs.writeFileSync(path.join(directory,'sentence-scanner-expanded-comparison.json'),JSON.stringify({cases:samples.length,variants:2,failures},null,2));
 if(failures.length)throw new Error(`原独立句界专项差异${failures.length}项；报告留在参考目录`);
 console.log(JSON.stringify({cases:samples.length,variants:2,matched:true,scope:'晓晓mode0全BMP/词内/句末/500边界连续与reset双路；服务与完整生产质量另验收'}));
}catch(error){console.error(error.message);process.exitCode=1;}
