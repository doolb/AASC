/** 对照同次标点至静音阶段组合。 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readReferenceCapture } from './reference_compare.mjs';
import { readPunctuationSilenceReference } from './punctuation_silence_reference.mjs';
import { applyNativePunctuationSilence } from './native_punctuation_silence.mjs';
import { loadNativeSyllableDelimiters,buildNativeQuoteWords } from './native_syllable_count.mjs';
import { loadNativeQuotePatterns,buildNativeQuoteRanges } from './native_quote_ranges.mjs';
try{
  if(!process.argv[2])throw new Error('请提供隔离参考目录');
  const directory=path.resolve(process.argv[2]);readReferenceCapture(directory,{requireComplete:true});
  const captures=readPunctuationSilenceReference(directory),models=path.resolve(process.argv[3]||path.join(path.dirname(fileURLToPath(import.meta.url)),'../tts-server/models/extracted'));
  const delimiter=loadNativeSyllableDelimiters(models),patterns=loadNativeQuotePatterns(models);let words=0,events=0,inserted=0;
  for(const {origin,punctuation,quote,sentenceEnd,boundary,silence} of captures){
    if(origin.status<0||punctuation.status<0||quote.status<0||sentenceEnd.status<0||boundary.status<0||silence.status<0)throw new Error('原跨阶段处理失败');
    if(JSON.stringify(origin.patterns)!==JSON.stringify(patterns))throw new Error('原范围符号表不一致');
    const groups=buildNativeQuoteRanges(origin.words,patterns);
    if(JSON.stringify(groups)!==JSON.stringify(origin.groups)||JSON.stringify(groups)!==JSON.stringify(quote.groups))throw new Error('原范围与后续阶段不一致');
    if(JSON.stringify(buildNativeQuoteWords(quote.before,delimiter))!==JSON.stringify(quote.before))throw new Error('原音节链计数不一致');
    const result=applyNativePunctuationSilence(punctuation.before,punctuation.options,quote.before,groups,quote.config,delimiter,sentenceEnd.before,sentenceEnd.mode,boundary.before,boundary.language,silence.before,silence.config);
    const observed=silence.events.map(({source,word,config,result,hasMarker,following})=>({source,word,config,result,hasMarker,following}));
    if(JSON.stringify(result.processed)!==JSON.stringify(punctuation.after)||JSON.stringify(result.quoted)!==JSON.stringify(quote.after)||JSON.stringify(result.ended)!==JSON.stringify(sentenceEnd.after)||JSON.stringify(result.bounded)!==JSON.stringify(boundary.after)||JSON.stringify(result.events)!==JSON.stringify(observed)||JSON.stringify(result.words)!==JSON.stringify(silence.after))throw new Error('原跨阶段结果不一致');
    words+=silence.before.length;events+=result.events.length;inserted+=result.words.length-silence.before.length;
  }
  if(!events)throw new Error('缺少跨阶段时长事件');
  console.log(JSON.stringify({calls:captures.length,words,events,inserted,matched:true,scope:'受限标点到静音词链；其余入口词字段和配置来自原DLL'}));
}catch(error){console.error(error.message);process.exitCode=1;}
