/** 比较本地语言资源词表与原对象摘要及实际ASCII匹配。 */
import path from 'node:path';import {fileURLToPath} from 'node:url';
import {readReferenceCapture} from './reference_compare.mjs';import {readSentenceSpecialModelReference} from './sentence_special_model_reference.mjs';
import {loadNativeSentenceSpecialResource,hashNativeSentenceSpecialEntries} from './native_sentence_special_resource.mjs';import {matchNativeSentenceSpecial} from './native_sentence_special.mjs';
import {readSentenceSpecialTokenReference} from './sentence_special_token_reference.mjs';import {projectNativeSentenceToken} from './native_sentence_token.mjs';
const project=path.dirname(fileURLToPath(import.meta.url));
try{
  if(!process.argv[2])throw new Error('请提供隔离参考目录');const directory=path.resolve(process.argv[2]);readReferenceCapture(directory,{requireComplete:true});
  const models=path.resolve(process.argv[3]||path.join(project,'../tts-server/models/extracted')),reference=readSentenceSpecialModelReference(directory),resource=loadNativeSentenceSpecialResource(models);
  if(!resource||resource.entries.length!==reference.entries||resource.alternatives.length!==reference.alternatives||hashNativeSentenceSpecialEntries(resource.entries)!==reference.hash1||hashNativeSentenceSpecialEntries(resource.alternatives)!==reference.hash2)throw new Error('原语言对象词表摘要不一致');
  const tokens=readSentenceSpecialTokenReference(directory,resource.entries.length);let compared=0,uncovered=0,tokenCompared=0,tokenUncovered=0;
  for(let i=0;i<resource.entries.length;i++)for(let variant=0;variant<5;variant++){
    const word=resource.entries[i],tail=['','.','A','_',`(${resource.alternatives[0]})`][variant],text=word+tail,supported=/^[\x01-\x7f]+$/u.test(text),expected=reference.results[i*5+variant];
    if(!supported){if(expected!==-1||tokens[i*5+variant]!==null)throw new Error('原非ASCII参考标志不一致');uncovered++;tokenUncovered++;continue;}
    if(expected<0||matchNativeSentenceSpecial(text,{entries:resource.entries,alternatives:resource.alternatives})!==expected)throw new Error(`原语言特殊词匹配不一致：索引 ${i} 变体 ${variant}`);
    compared++;
    const token=tokens[i*5+variant];if(!token)throw new Error('原词元参考缺失');
    try{const actual=projectNativeSentenceToken(text,0,{special:resource});
      if(JSON.stringify(actual)!==JSON.stringify(token))throw new Error(`原词元不一致：索引 ${i} 变体 ${variant}`);tokenCompared++;
    }catch(error){if(error.code!=='NATIVE_SENTENCE_TOKEN_UNCOVERED')throw error;tokenUncovered++;}
  }
  console.log(JSON.stringify({entries:resource.entries.length,alternatives:resource.alternatives.length,compared,uncovered,tokenCompared,tokenUncovered,matched:true,scope:'中文资源词表与ASCII输入；非ASCII文本及完整句界未覆盖'}));
}catch(error){console.error(error.message);process.exitCode=1;}
