/** 核验原后分词替换前后六个词字段。 */
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {readReferenceCapture} from './reference_compare.mjs';
import {loadNativePostWordbreaker} from './native_post_wordbreaker.mjs';
import {rewriteNativePostWords} from './native_post_rewrite.mjs';
import {readPostRewriteReference} from './post_rewrite_reference.mjs';
const project=path.dirname(fileURLToPath(import.meta.url));
try {
  if(!process.argv[2])throw new Error('请提供隔离参考目录');
  const directory=path.resolve(process.argv[2]);readReferenceCapture(directory,{requireComplete:true});
  const references=readPostRewriteReference(directory),model=loadNativePostWordbreaker(path.resolve(process.argv[3]||path.join(project,'../tts-server/models/extracted')));
  if(!model)throw new Error('缺少原中文后分词资源');
  const matcher=model.createTemplateMatcher();let words=0,replacements=0;
  for(let index=0;index<references.length;index++){
    const result=rewriteNativePostWords(model,matcher,references[index].before,85);
    if(JSON.stringify(result.words)!==JSON.stringify(references[index].after))throw new Error(`原后分词词链结果不一致：${index}`);
    words+=result.words.length;replacements+=result.replacements;
  }
  console.log(JSON.stringify({calls:references.length,words,replacements,matched:true,
    scope:'后分词六个词字段；不代表其他对象字段或完整前端'}));
} catch(error){console.error(error.message);process.exitCode=1;}
