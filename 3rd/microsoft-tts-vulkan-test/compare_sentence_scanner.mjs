/** 全量比较独立句界结果，扫描器不接收任何参考字段或词元结果。 */
import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';
import {readReferenceCapture} from './reference_compare.mjs';
import {readSentenceTokenReference} from './sentence_token_reference.mjs';
import {isNativeSentenceSpace} from './native_sentence_space.mjs';
import {readSentenceBreakReference} from './sentence_break_reference.mjs';
import {buildSentenceBreakSamples} from './sentence_break_samples.mjs';
import {readSentenceLanguageReference,assertNativeSentenceLanguageResource} from './sentence_language_reference.mjs';
import {loadNativeSentenceSpecialResource} from './native_sentence_special_resource.mjs';
import {loadNativeSentenceUnicode} from './native_sentence_unicode.mjs';
import {createNativeSentenceAbbreviation} from './native_sentence_abbreviation.mjs';
import {createNativeSentenceScanner} from './native_sentence_scanner.mjs';
try{
 if(!process.argv[2])throw new Error('请提供同次原参考目录');
 const directory=path.resolve(process.argv[2]),models=path.resolve(process.argv[3]||path.join(path.dirname(fileURLToPath(import.meta.url)),'../tts-server/models/extracted'));
 readReferenceCapture(directory,{requireComplete:true});
 const special=loadNativeSentenceSpecialResource(models),language=assertNativeSentenceLanguageResource(readSentenceLanguageReference(directory),special),unicode=loadNativeSentenceUnicode(models);
 if(!language.phoneConfigPresent||!unicode)throw new Error('实际Unicode配置缺失');
 const abbreviation=createNativeSentenceAbbreviation({otherListsAbsent:language.otherListsAbsent,language:2052,unicodeVowel:code=>!!(unicode.query(code)?.flags&1)});
 let observed=[];const scanner=createNativeSentenceScanner({special,abbreviation,mode:0,language:2052,...language,onToken:token=>observed.push(token)}),samples=buildSentenceBreakSamples(),reference=readSentenceBreakReference(directory),groups=readSentenceTokenReference(directory),failures=[];let events=0;
 for(let index=0;index<samples.length;index++){
  try{
   observed=[];const actual=scanner.scan(samples[index]);if(JSON.stringify(actual)!==JSON.stringify(reference[index]))failures.push({index,text:samples[index],actual,expected:reference[index]});
   let leading=0;while(leading<Math.min(samples[index].length,500)&&isNativeSentenceSpace(samples[index].charCodeAt(leading)))leading++;
   const expected=groups[index].map(event=>{
    const {offset,available,mode,before,status,type,start,length,attribute,flags,end}=event;
    if(offset!==leading||available!==samples[index].length-leading||mode!==0)throw new Error('原词元切片配置尚未覆盖');
    return {before,status,type,start,length,attribute,flags,end};
   });
   events+=expected.length;
   if(JSON.stringify(observed)!==JSON.stringify(expected))failures.push({index,text:samples[index],observed,expectedEvents:expected});
  }
  catch(error){failures.push({index,text:samples[index],error:error.message});}
 }
 fs.writeFileSync(path.join(directory,'sentence-scanner-comparison.json'),JSON.stringify({cases:samples.length,events,failures},null,2));
 if(failures.length)throw new Error(`原独立句界差异${failures.length}项；报告留在参考目录`);
 console.log(JSON.stringify({cases:samples.length,events,matched:true,scope:'晓晓mode0现有人工句界全部字段；服务及扩展专项另验收'}));
}catch(error){console.error(error.message);process.exitCode=1;}
