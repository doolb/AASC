/** 核验已规范化输入到原韵律入口文本的同次四路参考。 */
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {readReferenceCapture} from './reference_compare.mjs';
import {readPostOriginReference} from './post_origin_reference.mjs';
import {readPostRewriteReference} from './post_rewrite_reference.mjs';
import {readNormalizerTraceLines} from './normalizer_trace.mjs';
import {readPostProsodyReference} from './post_prosody_reference.mjs';
import {loadNativePostPipeline} from './native_post_pipeline.mjs';
const project=path.dirname(fileURLToPath(import.meta.url));
const decode=(hex)=>{
  if(hex.length%4 || hex.length>32768 || /[^0-9a-f]/u.test(hex))throw new Error('原规范化追踪编码无效');
  let text='';for(let at=0;at<hex.length;at+=4)text+=String.fromCharCode(parseInt(hex.slice(at,at+4),16));
  return text;
};
export function compareProsodyPipeline(directory,modelDirectory=path.join(project,'../tts-server/models/extracted')) {
  directory=path.resolve(directory);readReferenceCapture(directory,{requireComplete:true});
  const origin=readPostOriginReference(directory),rewrite=readPostRewriteReference(directory),prosody=readPostProsodyReference(directory);
  const lines=readNormalizerTraceLines(directory,{allowEmpty:true});
  if(origin.length!==1 || rewrite.length!==1 || prosody.length!==1)throw new Error('当前组合仅覆盖同次各一段追踪');
  const expected=lines.map((line)=>{
    const match=/^status=(-?\d+) attrs=(\d+) scope=([0-9a-f]*) text=([0-9a-f]*) count=(\d+)((?: word=[0-9a-f]*)*)$/u.exec(line);
    if(!match || ![0,1].includes(Number(match[1])) || Number(match[2])!==0)throw new Error('原规范化调用含未覆盖状态或属性');
    const words=[...match[6].matchAll(/ word=([0-9a-f]*)/gu)].map((item)=>decode(item[1]));
    if(words.length!==Number(match[5]))throw new Error('原规范化输出词数量不一致');
    return {text:decode(match[4]),scope:decode(match[3]),status:Number(match[1]),words};
  });
  const pipeline=loadNativePostPipeline(path.resolve(modelDirectory),{otherRecognizersInactive:true});
  const result=pipeline.prepareProsody(origin[0].source,{normalizerAttributesAbsent:true}),initial=result.chain.map(({type,text,category,tag})=>({type,text,category,tag}));
  if(JSON.stringify(initial)!==JSON.stringify(origin[0].words))throw new Error('原初始词链与独立重建不一致');
  const base=(rewrite[0].before[0].start-result.before[0].start)>>>0;
  const shift=(words)=>words.map((word)=>({...word,start:(word.start+base)>>>0}));
  if(JSON.stringify(shift(result.before))!==JSON.stringify(rewrite[0].before) || JSON.stringify(shift(result.after))!==JSON.stringify(rewrite[0].after))throw new Error('原后分词词链与独立重建不一致');
  if(JSON.stringify(result.normalizations)!==JSON.stringify(expected))throw new Error('原规范化调用与独立重建不一致');
  if(JSON.stringify(result.prosodyWords)!==JSON.stringify(prosody[0]))throw new Error('原韵律入口文本与独立重建不一致');
  return {initialWords:result.chain.length,normalizations:expected.length,prosodyWords:prosody[0].length,matched:true,
    scope:'已规范化输入至韵律入口文本；不代表原始输入转换或完整韵律'};
}
if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{if(!process.argv[2])throw new Error('请提供隔离参考目录');console.log(JSON.stringify(compareProsodyPipeline(process.argv[2],process.argv[3])));}
  catch(error){console.error(error.message);process.exitCode=1;}
}
