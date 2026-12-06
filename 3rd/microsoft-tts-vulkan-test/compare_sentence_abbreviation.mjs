/** 逐项核验真实语言及非空Unicode配置，不读取参考数据作为运行时规则。 */
import path from 'node:path';import {fileURLToPath} from 'node:url';
import {readReferenceCapture} from './reference_compare.mjs';
import {readSentenceLanguageReference,assertNativeSentenceLanguageResource} from './sentence_language_reference.mjs';
import {loadNativeSentenceSpecialResource} from './native_sentence_special_resource.mjs';
import {loadNativeSentenceUnicode} from './native_sentence_unicode.mjs';
import {buildSentenceAbbreviationSamples} from './sentence_abbreviation_samples.mjs';
import {readSentenceAbbreviationReference} from './sentence_abbreviation_reference.mjs';
import {createNativeSentenceAbbreviation} from './native_sentence_abbreviation.mjs';
try{
 if(!process.argv[2])throw new Error('请提供同次原参考目录');
 const directory=path.resolve(process.argv[2]),models=path.resolve(process.argv[3]||path.join(path.dirname(fileURLToPath(import.meta.url)),'../tts-server/models/extracted'));
 readReferenceCapture(directory,{requireComplete:true});
 const language=assertNativeSentenceLanguageResource(readSentenceLanguageReference(directory),loadNativeSentenceSpecialResource(models)),unicode=loadNativeSentenceUnicode(models);
 if(!language.phoneConfigPresent||!unicode)throw new Error('真实Unicode配置缺失');
 const encoder=createNativeSentenceAbbreviation({otherListsAbsent:language.otherListsAbsent,language:2052,unicodeVowel:code=>!!(unicode.query(code)?.flags&1)});
 const words=buildSentenceAbbreviationSamples(),reference=readSentenceAbbreviationReference(directory,words),failures=[];
 for(let index=0;index<words.length;index++){
  const actual=encoder.prepare(words[index]);if(JSON.stringify(actual)!==JSON.stringify(reference[index]))failures.push({index,text:words[index],actual,expected:reference[index]});
 }
 if(failures.length)throw new Error(`真实配置缩写差异${failures.length}项；首项${JSON.stringify(failures[0])}`);
 console.log(JSON.stringify({cases:words.length,records:unicode.count,matched:true,scope:'晓晓真实语言及非空Unicode配置的1b6650；词内状态和句界另验收'}));
}catch(error){console.error(error.message);process.exitCode=1;}
