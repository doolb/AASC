/** 同次参考比较已规范化输入到后分词的研究组合。 */
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {readReferenceCapture} from './reference_compare.mjs';
import {readPostOriginReference} from './post_origin_reference.mjs';
import {readPostRewriteReference} from './post_rewrite_reference.mjs';
import {loadNativePostPipeline} from './native_post_pipeline.mjs';
const project=path.dirname(fileURLToPath(import.meta.url));
try {
  if(!process.argv[2])throw new Error('请提供隔离参考目录');
  const directory=path.resolve(process.argv[2]);readReferenceCapture(directory,{requireComplete:true});
  const origin=readPostOriginReference(directory),rewrite=readPostRewriteReference(directory);
  if(origin.length!==1 || rewrite.length!==1)throw new Error('当前组合仅覆盖同次各一段追踪');
  const pipeline=loadNativePostPipeline(path.resolve(process.argv[3]||path.join(project,'../tts-server/models/extracted')),
    {otherRecognizersInactive:true});
  const relative=pipeline.reconstruct(origin[0].source);
  const initial=relative.chain.map(({type,text,category,tag})=>({type,text,category,tag}));
  if(JSON.stringify(initial)!==JSON.stringify(origin[0].words))throw new Error('原初始词链与独立重建不一致');
  if(!relative.before.length || !rewrite[0].before.length)throw new Error('原词链为空');
  const base=(rewrite[0].before[0].start-relative.before[0].start)>>>0;
  const actual=pipeline.reconstruct(origin[0].source,{base});
  if(JSON.stringify(actual.before)!==JSON.stringify(rewrite[0].before))throw new Error('原改写前词对象与独立重建不一致');
  if(JSON.stringify(actual.after)!==JSON.stringify(rewrite[0].after))throw new Error('原改写后词对象与独立重建不一致');
  console.log(JSON.stringify({initialWords:actual.chain.length,outputWords:actual.after.length,replacements:actual.replacements,matched:true,
    scope:'原已规范化输入到后分词的六字段；未覆盖源文本之前转换或完整韵律'}));
} catch(error){console.error(error.message);process.exitCode=1;}
