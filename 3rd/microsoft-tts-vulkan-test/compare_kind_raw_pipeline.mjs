/** 对照单次普通中文请求至类别词链；按原工作者模板计算来源起点。 */
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {readReferenceCapture} from './reference_compare.mjs';
import {readInputRawReference} from './input_raw_reference.mjs';
import {readPostOriginReference} from './post_origin_reference.mjs';
import {readPostRewriteReference} from './post_rewrite_reference.mjs';
import {readKindContextReference} from './kind_context_reference.mjs';
import {compareProsodyPipeline} from './compare_prosody_pipeline.mjs';
import {loadNativePostPipeline} from './native_post_pipeline.mjs';
import {loadNativeKindRequestPipeline} from './native_kind_request.mjs';
const project=path.dirname(fileURLToPath(import.meta.url));
try{
  if(!process.argv[2])throw new Error('请提供隔离参考目录');const directory=path.resolve(process.argv[2]);readReferenceCapture(directory,{requireComplete:true});
  const models=path.resolve(process.argv[3]||path.join(project,'../tts-server/models/extracted'));
  const raw=readInputRawReference(directory),origin=readPostOriginReference(directory),rewrite=readPostRewriteReference(directory),captures=readKindContextReference(directory);
  const request=JSON.parse(fs.readFileSync(path.join(directory,'request.json'),'utf8'));if(raw.length!==1||origin.length!==1||rewrite.length!==1||raw[0]!==request.text)throw new Error('原请求含多段或内容不符');
  compareProsodyPipeline(directory,models);
  const post=loadNativePostPipeline(models,{otherRecognizersInactive:true}).reconstruct(origin[0].source);
  const expectedBase=(rewrite[0].before[0].start-post.before[0].start)>>>0;
  const voice='Microsoft Xiaoxiao (Natural) - Chinese (Simplified, China)';
  if(request.voice!=='Microsoft Xiaoxiao')throw new Error('仅覆盖已解析的晓晓音色');
  const pipeline=loadNativeKindRequestPipeline(models,{additionalMappingsAbsent:true,otherRecognizersInactive:true,normalizerAttributesAbsent:true});
  const result=pipeline.run(raw[0],{voice,speed:request.speed});if(result.base!==expectedBase)throw new Error('原工作者SSML来源起点不一致');if(result.source!==origin[0].source)throw new Error('原输入转换不一致');
  const first=captures[0];if(first.current!==0||captures.length!==result.words.length||first.words.length!==result.words.length)throw new Error('仅覆盖单条完整原词链');
  const fields=['text','language','kind','subtype','tag','start','length','attribute','groupFirst','normalSkip','sourceSpanNodes','pronNonempty'];
  for(let i=0;i<result.words.length;i++)for(const field of fields)if(result.words[i][field]!==first.words[i][field])throw new Error(`原类别入口不一致：词 ${i} 字段 ${field}`);
  for(let i=0;i<captures.length;i++){
    const ref=captures[i],step=result.classification.steps[i];
    if(ref.current!==i||ref.modelSize!==pipeline.modelSize||ref.defaultTag!==pipeline.defaultTag||ref.words.length!==result.words.length||ref.result.status!==step.status||JSON.stringify(ref.after)!==JSON.stringify(step.words))throw new Error('原连续类别分类不一致');
    const before=i?result.classification.steps[i-1].words:result.words;
    for(let j=0;j<ref.words.length;j++){
      for(const field of fields){const expected=field==='kind'||field==='subtype'?before[j][field]:result.words[j][field];if(ref.words[j][field]!==expected)throw new Error(`原连续词链入口不一致：词 ${j} 字段 ${field}`);}
      if(ref.words[j].secondarySkip!==1)throw new Error('原辅助跳过标志不一致');
    }
    for(let id=0;id<=20;id++)if(ref.attributes[id].status<0||ref.attributes[id].value!==step.attributes[id])throw new Error(`原类别上下文不一致：属性 ${id}`);
  }
  console.log(JSON.stringify({words:result.words.length,attributes:captures.length*21,matched:true,scope:'单段中文请求的独立输入、分词、受限实体属性、词性及类别分类；来源起点按已解析音色名与工作者SSML模板独立计算'}));
}catch(error){console.error(error.message);process.exitCode=1;}
