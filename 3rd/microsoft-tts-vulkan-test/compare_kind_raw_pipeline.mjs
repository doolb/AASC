/** 原拆段下，对照普通中文请求至各段类别词链。 */
import assert from'node:assert/strict';
import{splitNativePlainRequest}from'./native_plain_request_encoder.mjs';
import{loadNativeSentenceLanguage}from'./native_sentence_language.mjs';
import{nativeWorkerSsmlTextOffset}from'./native_worker_ssml.mjs';
import{readCasePronunciationReference}from'./case_pronunciation_reference.mjs';
import{parseNativePosChainReference}from'./native_pos_chain_reference.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {readReferenceCapture} from './reference_compare.mjs';
import {readInputRawReference} from './input_raw_reference.mjs';
import {readPostOriginReference} from './post_origin_reference.mjs';
import {readPostRewriteReference} from './post_rewrite_reference.mjs';
import {readPostProsodyReference} from './post_prosody_reference.mjs';
import {readNormalizerTraceLines} from './normalizer_trace.mjs';
import {readKindContextReference} from './kind_context_reference.mjs';
import {loadNativeKindRequestPipeline,mapNativeKindPronunciations} from './native_kind_request.mjs';
import {loadNativePhoneMapping} from './native_phone_mapping.mjs';import {readQuoteChainReference} from './quote_chain_reference.mjs';
import {assertNativeEncoderReference} from './native_encoder_reference.mjs';
const project=path.dirname(fileURLToPath(import.meta.url));
const decode=(hex)=>{if(hex.length%4||hex.length>32768||/[^0-9a-f]/u.test(hex))throw new Error('原规范化追踪编码无效');let text='';for(let i=0;i<hex.length;i+=4)text+=String.fromCharCode(parseInt(hex.slice(i,i+4),16));return text;};
try{
  const plainRequest=process.argv.includes('--plain-request'),mixedSegment=process.argv.includes('--mixed-segment'),normalizedSegment=process.argv.includes('--normalized-segment'),independent=process.argv.includes('--independent'),pronunciations=process.argv.includes('--pronunciations'),english=process.argv.includes('--english'),englishSegment=process.argv.includes('--english-segment'),args=process.argv.slice(2).filter((arg)=>!['--independent','--pronunciations','--english','--english-segment','--normalized-segment','--mixed-segment','--plain-request'].includes(arg));
  if(plainRequest&&(mixedSegment||english||independent||pronunciations||englishSegment||normalizedSegment))throw new Error('plain请求比较不能叠加单段模式');
  if(mixedSegment&&(english||independent||pronunciations||englishSegment||normalizedSegment))throw new Error('混语比较仅覆盖单段词链');
  if(normalizedSegment&&(english||independent||pronunciations||englishSegment))throw new Error('规范化比较仅覆盖单段词链');
  if(englishSegment&&(english||independent||pronunciations))throw new Error('英文单段比较不包含独立断句或发音');
  if(english&&(!independent||!pronunciations))throw new Error('英文对照要求独立拆段和音素核验');
  if(pronunciations&&!independent)throw new Error('音素对照要求独立拆段');
  if(!args[0])throw new Error('请提供隔离参考目录');const directory=path.resolve(args[0]);readReferenceCapture(directory,{requireComplete:true});
  const models=path.resolve(args[1]||path.join(project,'../tts-server/models/extracted'));
  const raw=readInputRawReference(directory),origin=readPostOriginReference(directory),rewrite=readPostRewriteReference(directory),prosody=readPostProsodyReference(directory),captures=readKindContextReference(directory);
  const request=JSON.parse(fs.readFileSync(path.join(directory,'request.json'),'utf8'));if(!plainRequest&&raw.join('')!==request.text||raw.length!==origin.length||raw.length!==rewrite.length||raw.length!==prosody.length)throw new Error('原请求段落不连续或各阶段数量不一致');
  const groups=[];for(const item of captures){if(item.current===0)groups.push([]);if(!groups.length)throw new Error('原类别词链缺少首调用');groups.at(-1).push(item);}
  if(groups.length!==raw.length)throw new Error('原类别词链与请求段落数量不一致');
  const voice='Microsoft Xiaoxiao (Natural) - Chinese (Simplified, China)';if(request.voice!=='Microsoft Xiaoxiao')throw new Error('仅覆盖已解析的晓晓音色');
  const pipeline=loadNativeKindRequestPipeline(models,{additionalMappingsAbsent:true,otherRecognizersInactive:true,normalizerAttributesAbsent:true});
  if(independent&&!english&&JSON.stringify(pipeline.split(request.text))!==JSON.stringify(raw))throw new Error('独立拆段与原请求不一致');
  if(english&&(raw.length!==1||raw[0]!==request.text))throw new Error('原英文请求段落不一致');
  if(englishSegment&&(raw.length!==1||raw[0]!==request.text))throw new Error('原英文单段请求不一致');
  if((normalizedSegment||mixedSegment)&&(raw.length!==1||raw[0]!==request.text))throw new Error('原规范化请求不是单段');
  const ranges=plainRequest?splitNativePlainRequest(request.text,loadNativeSentenceLanguage(models)):null;
  if(plainRequest)assert.deepEqual(ranges.map(segment=>segment.text),raw,'独立plain请求段落不一致');
  const results=plainRequest?ranges.map(segment=>pipeline.runMixedSegment(segment.text,{voice,speed:request.speed,sourceBase:nativeWorkerSsmlTextOffset(voice,request.speed)+segment.start})):mixedSegment?[pipeline.runMixedSegment(raw[0],{voice,speed:request.speed})]:normalizedSegment?[pipeline.runNormalizedSegment(raw[0],{voice,speed:request.speed})]:englishSegment?[pipeline.runEnglishSegment(raw[0],{voice,speed:request.speed})]:english?pipeline.runEnglishRequest(request.text,{voice,speed:request.speed}):independent?pipeline.runRequest(request.text,{voice,speed:request.speed}):pipeline.runSegments(raw,{voice,speed:request.speed});
  if(plainRequest||normalizedSegment||mixedSegment){
    const manifest=JSON.parse(fs.readFileSync(path.join(directory,'capture-complete.json'),'utf8'));
    if(manifest.casePronunciationTrace){const events=readCasePronunciationReference(directory);
      if(events.some(event=>event.call===23))assert.deepEqual(parseNativePosChainReference(events).map(({before,after})=>({before,after})),results.flatMap(result=>result.posPasses),'原POS完整入口/出口不一致');}
  }
  const expectedNormalizations=readNormalizerTraceLines(directory,{allowEmpty:true}).map((line)=>{
    const m=/^status=(-?\d+) attrs=(\d+) scope=([0-9a-f]*) text=([0-9a-f]*) count=(\d+)((?: word=[0-9a-f]*)*)$/u.exec(line);
    if(!m||![0,1].includes(Number(m[1]))||Number(m[2])!==0)throw new Error('原规范化含未覆盖状态或属性');
    const words=[...m[6].matchAll(/ word=([0-9a-f]*)/gu)].map((item)=>decode(item[1]));if(words.length!==Number(m[5]))throw new Error('原规范化结果不完整');
    return {text:decode(m[4]),scope:decode(m[3]),status:Number(m[1]),words};
  });
  if(JSON.stringify(results.flatMap((x)=>x.post.normalizations))!==JSON.stringify(expectedNormalizations))throw new Error('原规范化结果不一致');
  let words=0,attributes=0;const fields=['text','language','kind','subtype','tag','start','length','attribute','groupFirst','normalSkip','sourceSpanNodes','pronNonempty'];
  for(let group=0;group<groups.length;group++){
    const result=results[group],refGroup=groups[group],first=refGroup[0],p=result.post;
    if(result.source!==origin[group].source)throw new Error('原输入转换不一致');
    const initial=p.chain.map(({type,text,category,tag})=>({type,text,category,tag})),shift=(items)=>items.map((word)=>({...word,start:(word.start+result.base)>>>0}));
    if(JSON.stringify(initial)!==JSON.stringify(origin[group].words)||JSON.stringify(shift(p.before))!==JSON.stringify(rewrite[group].before)||JSON.stringify(shift(p.after))!==JSON.stringify(rewrite[group].after)||JSON.stringify(p.prosodyWords)!==JSON.stringify(prosody[group]))throw new Error('原分词或规范化阶段不一致');
    if(first.current!==0||refGroup.length!==result.words.length||first.words.length!==result.words.length)throw new Error('原类别词链不完整');
    for(let i=0;i<refGroup.length;i++){
      const ref=refGroup[i],step=result.classification.steps[i];
      if(ref.current!==i||ref.modelSize!==pipeline.modelSize||ref.defaultTag!==pipeline.defaultTag||ref.words.length!==result.words.length||ref.result.status!==step.status||JSON.stringify(ref.after)!==JSON.stringify(step.words))throw new Error('原连续类别分类不一致');
      const before=i?result.classification.steps[i-1].words:result.words;
      for(let j=0;j<ref.words.length;j++){
        for(const field of fields){const expected=field==='kind'||field==='subtype'?before[j][field]:result.words[j][field];if(ref.words[j][field]!==expected)throw new Error(`原连续词链入口不一致：词 ${j} 字段 ${field}`);}
        if(ref.words[j].secondarySkip!==1)throw new Error('原辅助跳过标志不一致');
      }
      for(let id=0;id<=20;id++)if(ref.attributes[id].status<0||ref.attributes[id].value!==step.attributes[id])throw new Error(`原类别上下文不一致：属性 ${id}`);
    }
    words+=result.words.length;attributes+=refGroup.length*21;
  }
  let mappedWords=0,mappedPhones=0;
  if(pronunciations){
    const mapping=loadNativePhoneMapping(models),quotes=readQuoteChainReference(directory);if(!mapping||quotes.length!==results.length)throw new Error('原发音阶段段落不一致');
    for(let i=0;i<results.length;i++){
      const actual=english?[{index:0,ids:results[i].encoded.backendIds}]:mapNativeKindPronunciations(results[i],mapping),expected=quotes[i].before.filter((word)=>word.kind===0);
      if(actual.length!==expected.length)throw new Error(`原发音词数量不一致：段 ${i}`);
      for(let j=0;j<actual.length;j++){
        if(!expected[j].pronNonempty||JSON.stringify(actual[j].ids)!==JSON.stringify(expected[j].pronCodes))throw new Error(`原发音不一致：段 ${i} 词 ${j}`);
        mappedWords++;mappedPhones+=actual[j].ids.length;
      }
    }
  }
  if(english)assertNativeEncoderReference(directory,results[0].encoded);
  console.log(JSON.stringify({segments:groups.length,words,attributes,...(pronunciations?{mappedWords,mappedPhones}:{}),matched:true,scope:englishSegment?'原拆段下受限英文输入、词链及类别分类；发音和独立断句未覆盖':english?'独立受限英文单词拆段、词链、类别、后端码和编码器输入；完整韵律及音频等价未覆盖':pronunciations?'独立受限拆段、词链、类别及后端音素；完整韵律和声学输入未覆盖':independent?'独立受限拆段、输入、分词、受限实体属性、词性及类别分类':'原拆段下独立输入、分词、受限实体属性、词性及类别分类；拆段边界仍取原参考'}));
}catch(error){console.error(error.message);process.exitCode=1;}
