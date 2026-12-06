/** 核验同次实际配置与独立本地资源查询，不导出模型记录/字符串。 */
import path from 'node:path';import {fileURLToPath} from 'node:url';
import {readReferenceCapture} from './reference_compare.mjs';
import {readSentenceUnicodeReference} from './sentence_unicode_reference.mjs';
import {loadNativeSentenceUnicode} from './native_sentence_unicode.mjs';
try{
 if(!process.argv[2])throw new Error('请提供同次原参考目录');
 const directory=path.resolve(process.argv[2]),models=path.resolve(process.argv[3]||path.join(path.dirname(fileURLToPath(import.meta.url)),'../tts-server/models/extracted'));
 readReferenceCapture(directory,{requireComplete:true});const reference=readSentenceUnicodeReference(directory),native=loadNativeSentenceUnicode(models);
 if(!native||native.count!==reference.count||native.guid!==reference.guid||native.recordHash!==reference.recordHash)throw new Error('原Unicode记录及源摘要不一致');
 let present=0,vowels=0;
 for(let code=0;code<65536;code++){
  const record=native.query(code),value=record?1|((record.flags&1)?2:0):0;
  if(value!==reference.valueAt(code))throw new Error(`原Unicode配置不一致：码元${code.toString(16)}`);
  if(record)present++;if(value&2)vowels++;
 }
 console.log(JSON.stringify({records:native.count,codeUnits:65536,present,vowels,matched:true,scope:'晓晓真实Unicode配置的记录摘要、全BMP存在/元音位；完整词内/句界另验收'}));
}catch(error){console.error(error.message);process.exitCode=1;}
