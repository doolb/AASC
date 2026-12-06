/** 核验真实特殊词表的全部UTF16变体，未覆盖或旧跳过记录均拒绝。 */
import path from 'node:path';import {fileURLToPath} from 'node:url';
import {readReferenceCapture} from './reference_compare.mjs';import {readSentenceSpecialModelReference} from './sentence_special_model_reference.mjs';
import {hashNativeSentenceSpecialEntries} from './native_sentence_special_resource.mjs';import {matchNativeSentenceSpecial} from './native_sentence_special.mjs';
import {readSentenceSpecialTokenReference} from './sentence_special_token_reference.mjs';
import {loadNativeSentenceLanguage} from './native_sentence_language.mjs';import {projectNativeSentenceTokenMachine} from './native_sentence_token_machine.mjs';
const project=path.dirname(fileURLToPath(import.meta.url));
try{
 if(!process.argv[2])throw new Error('请提供隔离参考目录');const directory=path.resolve(process.argv[2]);readReferenceCapture(directory,{requireComplete:true});
 const models=path.resolve(process.argv[3]||path.join(project,'../tts-server/models/extracted')),reference=readSentenceSpecialModelReference(directory),language=loadNativeSentenceLanguage(models),resource=language.special;
 if(resource.entries.length!==reference.entries||resource.alternatives.length!==reference.alternatives||hashNativeSentenceSpecialEntries(resource.entries)!==reference.hash1||hashNativeSentenceSpecialEntries(resource.alternatives)!==reference.hash2)throw new Error('原语言对象词表摘要不一致');
 const tokens=readSentenceSpecialTokenReference(directory,resource.entries.length);let compared=0;
 for(let index=0;index<resource.entries.length;index++)for(let variant=0;variant<5;variant++){
  const tail=['','.','A','_',`(${resource.alternatives[0]})`][variant],text=resource.entries[index]+tail,expected=reference.results[index*5+variant];
  if(expected<0||matchNativeSentenceSpecial(text,resource)!==expected)throw new Error(`原语言特殊词匹配不一致或参考不足：索引${index}变体${variant}`);
  const token=tokens[index*5+variant];if(!token)throw new Error('原词元参考缺失或旧参考跳过');
  const actual=projectNativeSentenceTokenMachine(text,0,{...language,caseState:{upper:0,lower:0}});
  if(JSON.stringify(actual)!==JSON.stringify(token))throw new Error(`原特殊词元不一致：索引${index}变体${variant}`);compared++;
 }
 console.log(JSON.stringify({entries:resource.entries.length,alternatives:resource.alternatives.length,compared,uncovered:0,matched:true,scope:'全部99原特殊词及5种ASCII/Unicode变体的匹配和实际词元；外层句界另验收'}));
}catch(error){console.error(error.message);process.exitCode=1;}
