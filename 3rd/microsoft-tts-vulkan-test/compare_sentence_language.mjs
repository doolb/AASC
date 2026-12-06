/** 从本机资源和原实际接口元数据核验原语种布局，不导出词条。 */
import path from 'node:path';import {fileURLToPath} from 'node:url';
import {readReferenceCapture} from './reference_compare.mjs';
import {readSentenceLanguageReference,assertNativeSentenceLanguageResource} from './sentence_language_reference.mjs';
import {loadNativeSentenceSpecialResource} from './native_sentence_special_resource.mjs';
try{
 if(!process.argv[2])throw new Error('请提供隔离参考目录');
 const directory=path.resolve(process.argv[2]),models=path.resolve(process.argv[3]||path.join(path.dirname(fileURLToPath(import.meta.url)),'../tts-server/models/extracted'));
 readReferenceCapture(directory,{requireComplete:true});
 const reference=readSentenceLanguageReference(directory),options=assertNativeSentenceLanguageResource(reference,loadNativeSentenceSpecialResource(models));
 console.log(JSON.stringify({methods:reference.methods.length,lists:reference.lists.length,...options,matched:true,scope:'晓晓真实语言接口、空词表约束及特殊词摘要；完整词元/句界另验收'}));
}catch(error){console.error(error.message);process.exitCode=1;}
