/** 同次验证初始静音投影与后续范围入口；原入口词字段和配置仍来自DLL。 */
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {readReferenceCapture} from './reference_compare.mjs';
import {readInitialSilenceReference,readInitialQuoteLink} from './initial_silence_reference.mjs';
import {readQuoteRangesTrace} from './quote_ranges_trace.mjs';
import {selectNativeInitialSilence} from './native_initial_silence.mjs';
import {readPostOriginReference} from './post_origin_reference.mjs';
import {loadNativePostPipeline} from './native_post_pipeline.mjs';
import {loadNativeQuotePatterns,buildNativeQuoteRanges} from './native_quote_ranges.mjs';
import {buildNativeQuoteWordsFromText} from './native_quote_text.mjs';
const project=path.dirname(fileURLToPath(import.meta.url));
try {
  if(!process.argv[2])throw new Error('请提供隔离参考目录');
  const directory=path.resolve(process.argv[2]);readReferenceCapture(directory,{requireComplete:true});
  const args=[path.join(project,'compare_raw_quote_pipeline.mjs'),directory,...(process.argv[3]?[path.resolve(process.argv[3])]:[])];
  const upstream=spawnSync(process.execPath,args,{encoding:'utf8',timeout:60000});
  if(upstream.status!==0)throw new Error(`请求至范围对照失败：${upstream.stderr.trim()}`);
  const result=JSON.parse(upstream.stdout),stages=readInitialSilenceReference(directory),ranges=readQuoteRangesTrace(directory);
  if(!stages.length||ranges.length!==1||stages[0].status<0)throw new Error('仅覆盖首个成功的初始静音阶段和单个范围入口');
  const stage=stages[0];if(stage.mode!==0)throw new Error('自然参考不得含配置扰动');
  const index=selectNativeInitialSilence(stage.before,stage.config,stage.aux,{ready:stage.ready,pending:stage.pending});
  const expected=stage.before.map(({id,kind,text})=>({id,kind,text}));
  if(index!==null)expected.splice(index,0,{id:-1,kind:3,text:' '});
  const actual=stage.after.map(({id,kind,text})=>({id,kind,text}));
  if(JSON.stringify(expected)!==JSON.stringify(actual))throw new Error('首静音阶段与受限投影不一致');
  if(readInitialQuoteLink(directory)!==actual.length||JSON.stringify(actual.map(({kind,text})=>({kind,text})))!==JSON.stringify(ranges[0].words))throw new Error('首静音出口与范围入口词链不一致');
  if(index===null||index!==result.sentinelIndex)throw new Error('首静音候选与后续空白节点不一致');
  const models=path.resolve(process.argv[3]||path.join(project,'../tts-server/models/extracted'));
  const origin=readPostOriginReference(directory);if(origin.length!==1)throw new Error('仅覆盖单段词链');
  const independent=loadNativePostPipeline(models,{otherRecognizersInactive:true}).prepareProsody(origin[0].source,{normalizerAttributesAbsent:true});
  const groups=buildNativeQuoteRanges(buildNativeQuoteWordsFromText(independent.prosodyWords,index),loadNativeQuotePatterns(models));
  if(JSON.stringify(groups)!==JSON.stringify(ranges[0].groups))throw new Error('独立候选位置生成的范围不一致');
  console.log(JSON.stringify({...result,initialWords:stage.before.length,sentinelIndex:index,
    scope:'受限首调用候选至范围；后续静音调用、入口类别、读音指针、语言和配置仍来自原DLL'}));
}catch(error){console.error(error.message);process.exitCode=1;}
