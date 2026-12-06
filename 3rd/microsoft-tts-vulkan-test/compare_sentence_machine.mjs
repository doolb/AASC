/** 逐字段比较独立词元状态机与同次真实语言扫描事件，未覆盖项计为失败。 */
import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';
import {readReferenceCapture} from './reference_compare.mjs';
import {readSentenceTokenReference} from './sentence_token_reference.mjs';
import {buildSentenceBreakSamples} from './sentence_break_samples.mjs';
import {readSentenceLanguageReference,assertNativeSentenceLanguageResource} from './sentence_language_reference.mjs';
import {loadNativeSentenceSpecialResource} from './native_sentence_special_resource.mjs';
import {loadNativeSentenceUnicode} from './native_sentence_unicode.mjs';
import {createNativeSentenceAbbreviation} from './native_sentence_abbreviation.mjs';
import {projectNativeSentenceTokenMachine} from './native_sentence_token_machine.mjs';
try{
 if(!process.argv[2])throw new Error('请提供同次原参考目录');
 const directory=path.resolve(process.argv[2]),models=path.resolve(process.argv[3]||path.join(path.dirname(fileURLToPath(import.meta.url)),'../tts-server/models/extracted'));
 readReferenceCapture(directory,{requireComplete:true});
 const special=loadNativeSentenceSpecialResource(models),language=assertNativeSentenceLanguageResource(readSentenceLanguageReference(directory),special),unicode=loadNativeSentenceUnicode(models);
 if(!language.phoneConfigPresent||!unicode)throw new Error('实际Unicode配置缺失');
 const abbreviation=createNativeSentenceAbbreviation({otherListsAbsent:language.otherListsAbsent,language:2052,unicodeVowel:code=>!!(unicode.query(code)?.flags&1)});
 const samples=buildSentenceBreakSamples(),groups=readSentenceTokenReference(directory),failures=[];let events=0;
 for(let index=0;index<groups.length;index++){
  const caseState={upper:0,lower:0};
  for(const event of groups[index]){
   const text=samples[index].slice(event.offset,event.offset+event.available),{status,type,start,length,attribute,flags,end}=event,expected={status,type,start,length,attribute,flags,end};events++;
   try{
    const actual=projectNativeSentenceTokenMachine(text,event.before,{mode:event.mode,special,groupBrackets:language.groupBrackets,caseState,abbreviation,otherListsAbsent:language.otherListsAbsent});
    if(JSON.stringify(actual)!==JSON.stringify(expected))failures.push({index,text,event,actual,expected});
   }catch(error){failures.push({index,text,event,error:error.message});}
  }
 }
 fs.writeFileSync(path.join(directory,'sentence-machine-comparison.json'),JSON.stringify({samples:samples.length,events,failures},null,2));
 if(failures.length)throw new Error(`原真实词元差异${failures.length}项；报告留在参考目录`);
 console.log(JSON.stringify({samples:samples.length,events,matched:true,scope:'晓晓实际语言mode0全部现有句子词元事件；外层句界另验收'}));
}catch(error){console.error(error.message);process.exitCode=1;}
