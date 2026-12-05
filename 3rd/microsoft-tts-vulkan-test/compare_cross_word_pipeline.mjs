/** 同次隔离参考对照受限英文跨语言候选，不输出词典、授权或音频。 */
import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';import {spawnSync} from 'node:child_process';
import {readReferenceCapture} from './reference_compare.mjs';
import {readInputRawReference} from './input_raw_reference.mjs';
import {readCasePronunciationReference} from './case_pronunciation_reference.mjs';
import {readQuoteChainReference} from './quote_chain_reference.mjs';
import {loadNativeKindRequestPipeline} from './native_kind_request.mjs';
import {loadNativeCrossWordPronouncer} from './native_cross_word_pronunciation.mjs';
import {loadNativeEnglishWordEncoder} from './native_english_word_encoder.mjs';
import {loadNativeLexicon} from './native_lexicon.mjs';import {loadNativeMixlingualLexicon} from './native_mixlingual_lexicon.mjs';
const project=path.dirname(fileURLToPath(import.meta.url)),unsupported='跨语言普通词发音输入无效或未覆盖';
try{
  const includeSpecial=process.argv.includes('--include-special'),args=process.argv.slice(2).filter((arg)=>arg!=='--include-special');
  if(!args[0])throw new Error('请提供同次组合参考目录');
  const directory=path.resolve(args[0]),models=path.resolve(args[1]||path.join(project,'../tts-server/models/extracted'));
  readReferenceCapture(directory,{requireComplete:true});
  const request=JSON.parse(fs.readFileSync(path.join(directory,'request.json'),'utf8'));
  if(request.voice!=='Microsoft Xiaoxiao'||request.speed!==0)throw new Error('仅覆盖晓晓默认语速');
  const raw=readInputRawReference(directory);if(raw.length!==1||raw[0]!==request.text)throw new Error('原请求不是单段');
  // 先核验从原段输入到独立词性、分类及全部上下文的完整链，不用原标签充当输入。
  const comparison=spawnSync(process.execPath,[path.join(project,'compare_kind_raw_pipeline.mjs'),directory,models,'--english-segment'],{encoding:'utf8',timeout:60000});
  if(comparison.status!==0)throw new Error('独立英文词链与原参考不一致');
  const voice='Microsoft Xiaoxiao (Natural) - Chinese (Simplified, China)',pipeline=loadNativeKindRequestPipeline(models,{additionalMappingsAbsent:true,otherRecognizersInactive:true,normalizerAttributesAbsent:true});
  const result=pipeline.runEnglishSegment(request.text,{voice,speed:0}),words=result.words.filter((item)=>/^[A-Za-z]+$/u.test(item.text));
  const trace=readCasePronunciationReference(directory),mapped=trace.filter((item)=>item.call===8),queries=trace.filter((item)=>item.call===11),quotes=readQuoteChainReference(directory);
  if(quotes.length!==1)throw new Error('原词对象段数不一致');
  const original=quotes[0].before.filter((item)=>item.kind===0&&item.pronNonempty);
  if(original.length!==words.length)throw new Error('原发音词数量不一致');
  const pronouncer=loadNativeCrossWordPronouncer(models),single=includeSpecial?loadNativeEnglishWordEncoder(models):null;
  const lexicon=includeSpecial?loadNativeLexicon(models,'EnUS'):null,mixlingual=includeSpecial?loadNativeMixlingualLexicon(models):null;
  if(includeSpecial&&(!single||!lexicon||!mixlingual))throw new Error('特殊词资源不可用');
  const seen=new Map(),expectedErrors=new Set(['英文单词编码器输入无效或未覆盖','混语单词编码器输入无效或未覆盖','原大小写发音组合无效或未覆盖']);let pointer=0,matched=0,multiple=0,skipped=0,special=0;
  for(let index=0;index<words.length;index++){
    const {text,tag}=words[index],number=seen.get(text)||0;seen.set(text,number+1);
    const query=queries.filter((item)=>item.text===text)[number];if(!query)throw new Error('同次混语查询缺失');
    const event=mapped[pointer]?.text===text?mapped[pointer++]:null;let actual;
    try{actual=pronouncer.prepare(text,tag);}catch(error){
      if(error?.message!==unsupported)throw error;
      const routed=includeSpecial&&(mixlingual.lookup(text)!==null||/^[A-Za-z]$/u.test(text)||/^[A-Z]{2}$/u.test(text)||lexicon.pronunciations(text).length===0);
      if(!routed){skipped++;continue;}
      try{actual=single.prepare(text);special++;}catch(failure){if(!expectedErrors.has(failure?.message))throw failure;skipped++;continue;}
    }
    if(query.flags!==80)throw new Error('原混语属性不一致');
    if(query.status===0){
      if(actual.sourceIds!==undefined||event||JSON.stringify(actual.backendIds)!==JSON.stringify(query.phones))throw new Error('原混语发音不一致');
    }else{
      if(query.status!==1||query.phones.length||!event||event.status!==0||event.flags!==1033||event.lex!==2052)throw new Error('原混语状态或跨语言映射不一致');
      const source=Array.from(event.scope,(value)=>value.charCodeAt(0));
      if(JSON.stringify(actual.sourceIds)!==JSON.stringify(source)||JSON.stringify(actual.backendIds)!==JSON.stringify(event.phones))throw new Error('原源音素或后端映射不一致');
    }
    if(JSON.stringify(actual.backendIds)!==JSON.stringify(original[index].pronCodes))throw new Error('原词对象后端码不一致');
    matched++;if(actual.candidateCount>1)multiple++;
  }
  if(pointer!==mapped.length)throw new Error('原跨语言映射含未关联词');
  console.log(JSON.stringify({words:words.length,matched,multiple,skipped,...(includeSpecial?{special}:{}),scope:'原拆段、独立词性下受限词源音素与后端码；整句韵律、声学输入及生产验收未覆盖'}));
}catch(error){console.error(error.message);process.exitCode=1;}
