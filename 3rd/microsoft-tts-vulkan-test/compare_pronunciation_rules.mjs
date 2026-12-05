/** 同次请求对照初始POS、实际FCS属性次序、来源13写回和最终后端，参考不参与独立计算。 */
import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';import assert from 'node:assert/strict';
import {readReferenceCapture} from './reference_compare.mjs';import {readCasePronunciationReference} from './case_pronunciation_reference.mjs';import {readInputRawReference} from './input_raw_reference.mjs';import {readKindContextReference} from './kind_context_reference.mjs';import {readQuoteChainReference} from './quote_chain_reference.mjs';
import {loadNativeKindRequestPipeline,mapNativeKindPronunciations} from './native_kind_request.mjs';import {loadNativePhoneMapping} from './native_phone_mapping.mjs';
try{
  if(!process.argv[2])throw new Error('请提供隔离参考目录');const directory=path.resolve(process.argv[2]),models=path.resolve(process.argv[3]||path.join(path.dirname(fileURLToPath(import.meta.url)),'../tts-server/models/extracted'));
  const request=JSON.parse(fs.readFileSync(path.join(directory,'request.json'),'utf8'));if(request.voice!=='Microsoft Xiaoxiao'||request.speed!==0)throw new Error('仅覆盖晓晓默认语速');
  readReferenceCapture(directory,{requireComplete:true});assert.deepEqual(readInputRawReference(directory),[request.text],'原请求分段不一致');
  const pipeline=loadNativeKindRequestPipeline(models,{additionalMappingsAbsent:true,otherRecognizersInactive:true,normalizerAttributesAbsent:true});
  const results=pipeline.runRequest(request.text,{voice:'Microsoft Xiaoxiao (Natural) - Chinese (Simplified, China)',speed:0});assert.equal(results.length,1,'仅覆盖单段');const result=results[0],events=readCasePronunciationReference(directory);
  const contexts=readKindContextReference(directory);assert.equal(contexts.length,result.words.length);assert.equal(contexts[0].current,0);assert.deepEqual(contexts[0].words.map(word=>({text:word.text,tag:word.tag})),result.words.map(word=>({text:word.text,tag:word.tag})),'原初始POS不一致');
  const attributes=result.fcsPronunciations.flatMap(word=>word.attributes.map(({attribute,value})=>({word:word.word,attribute,value})));
  const observed=events.filter(event=>event.call===19).map(event=>{assert.equal(event.status,0);assert.equal(event.auxiliary,1);return {word:event.text,attribute:event.flags,value:event.lex===0?Number(event.scope):event.scope};});
  assert.deepEqual(observed,attributes,'原FCS属性值或请求次序不一致');
  const writes=result.fcsPronunciations.filter(word=>word.source===13).map(word=>({word:word.word,phones:[...word.phones].map(phone=>phone.charCodeAt(0))}));
  assert.deepEqual(events.filter(event=>event.call===18&&event.caller===0x19b6b6).map(event=>{assert.equal(event.status,0);assert.equal(event.flags,13);assert.equal(event.auxiliary,13);return {word:event.text,phones:event.phones};}),writes,'原规则写回不一致');
  const crf=result.pronunciations.filter(word=>word.source===22).map(word=>({word:word.word,phones:[...word.phones].map(phone=>phone.charCodeAt(0))}));
  assert.deepEqual(events.filter(event=>event.call===18&&event.caller===0x1a3de5).map(event=>{assert.equal(event.status,0);assert.equal(event.flags,22);assert.equal(event.auxiliary,22);return {word:event.text,phones:event.phones};}),crf,'原CRF写回不一致');
  const quote=readQuoteChainReference(directory);assert.equal(quote.length,1);const actual=quote[0].before.filter(word=>word.kind===0).map(word=>word.pronCodes),mapped=mapNativeKindPronunciations(result,loadNativePhoneMapping(models)).map(word=>word.ids);assert.deepEqual(actual,mapped,'原最终后端音素不一致');
  console.log(JSON.stringify({words:result.words.length,attributes:attributes.length,rewrites:writes.length,crfRewrites:crf.length,matched:true,scope:'同次POS/FCS属性/写回/后端；未据此验收任意韵律或音频等价'}));
}catch(error){console.error(error.message);process.exitCode=1;}
