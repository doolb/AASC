/** 真实语言词内人工批次逐字段对照；所有失败保留，不跳过未知分支。 */
import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';
import {readReferenceCapture} from './reference_compare.mjs';
import {readSentenceLanguageReference,assertNativeSentenceLanguageResource} from './sentence_language_reference.mjs';
import {loadNativeSentenceSpecialResource} from './native_sentence_special_resource.mjs';
import {loadNativeSentenceUnicode} from './native_sentence_unicode.mjs';
import {createNativeSentenceAbbreviation} from './native_sentence_abbreviation.mjs';
import {buildSentenceWordSamples} from './sentence_word_samples.mjs';
import {readSentenceWordReference} from './sentence_word_reference.mjs';
import {projectNativeSentenceTokenMachine} from './native_sentence_token_machine.mjs';
try{
 if(!process.argv[2])throw new Error('请提供同次原参考目录');
 const directory=path.resolve(process.argv[2]),models=path.resolve(process.argv[3]||path.join(path.dirname(fileURLToPath(import.meta.url)),'../tts-server/models/extracted'));
 readReferenceCapture(directory,{requireComplete:true});
 const special=loadNativeSentenceSpecialResource(models),language=assertNativeSentenceLanguageResource(readSentenceLanguageReference(directory),special),unicode=loadNativeSentenceUnicode(models);
 if(!language.phoneConfigPresent||!unicode)throw new Error('实际Unicode配置缺失');
 const abbreviation=createNativeSentenceAbbreviation({otherListsAbsent:language.otherListsAbsent,language:2052,unicodeVowel:code=>!!(unicode.query(code)?.flags&1)});
 const words=buildSentenceWordSamples(),reference=readSentenceWordReference(directory,words),failures=[];
 for(let index=0;index<words.length;index++){
  const caseState={upper:0,lower:0};
  try{
   const token=projectNativeSentenceTokenMachine(words[index],0,{special,groupBrackets:language.groupBrackets,caseState,abbreviation,otherListsAbsent:language.otherListsAbsent}),actual={...token,...caseState};
   if(JSON.stringify(actual)!==JSON.stringify(reference[index]))failures.push({index,text:words[index],actual,expected:reference[index]});
  }catch(error){failures.push({index,text:words[index],error:error.message});}
 }
 fs.writeFileSync(path.join(directory,'sentence-word-comparison.json'),JSON.stringify({cases:words.length,failures},null,2));
 if(failures.length)throw new Error(`原真实词内差异${failures.length}项；报告留在参考目录`);
 console.log(JSON.stringify({cases:words.length,matched:true,scope:'晓晓实际语言mode0词内专项及大小写；外层句界另验收'}));
}catch(error){console.error(error.message);process.exitCode=1;}
