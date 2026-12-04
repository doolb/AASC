/** 从真实原词链和原符号表重建范围。 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readReferenceCapture } from './reference_compare.mjs';
import { readQuoteRangesTrace } from './quote_ranges_trace.mjs';
import { buildNativeQuoteRanges,loadNativeQuotePatterns } from './native_quote_ranges.mjs';
try{
  if(!process.argv[2])throw new Error('请提供隔离参考目录');
  const directory=path.resolve(process.argv[2]);readReferenceCapture(directory,{requireComplete:true});
  const captures=readQuoteRangesTrace(directory),patterns=loadNativeQuotePatterns(path.resolve(process.argv[3]||path.join(path.dirname(fileURLToPath(import.meta.url)),'../tts-server/models/extracted')));let words=0,groups=0;
  for(const capture of captures){
    if(capture.status<0)throw new Error('原范围阶段失败');
    if(JSON.stringify(patterns)!==JSON.stringify(capture.patterns))throw new Error('原范围符号表与语言资源不一致');
    const actual=buildNativeQuoteRanges(capture.words,patterns);words+=capture.words.length;groups+=actual.length;
    if(JSON.stringify(actual)!==JSON.stringify(capture.groups))throw new Error('原范围阶段不一致');
  }
  console.log(JSON.stringify({calls:captures.length,words,groups,matched:true,scope:'本地资源表与原词链；完整前端未覆盖'}));
}catch(error){console.error(error.message);process.exitCode=1;}
