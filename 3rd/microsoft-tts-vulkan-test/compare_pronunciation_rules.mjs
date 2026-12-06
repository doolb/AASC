/** 同次请求对照初始POS、实际FCS属性次序、来源13写回和最终后端，参考不参与独立计算。 */
import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';import assert from 'node:assert/strict';
import {readReferenceCapture} from './reference_compare.mjs';import {readCasePronunciationReference} from './case_pronunciation_reference.mjs';import {readInputRawReference} from './input_raw_reference.mjs';import {readKindContextReference} from './kind_context_reference.mjs';import {readQuoteChainReference} from './quote_chain_reference.mjs';
import {loadNativeKindRequestPipeline,mapNativeKindPronunciations} from './native_kind_request.mjs';import {loadNativePhoneMapping} from './native_phone_mapping.mjs';
try{
  const rnnTrace=process.argv.includes('--rnn-trace'),fallbackTrace=process.argv.includes('--fallback-trace'),args=process.argv.slice(2).filter(arg=>!['--rnn-trace','--fallback-trace'].includes(arg));
  if(!args[0])throw new Error('请提供隔离参考目录');const directory=path.resolve(args[0]),models=path.resolve(args[1]||path.join(path.dirname(fileURLToPath(import.meta.url)),'../tts-server/models/extracted'));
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
  const fallback=result.lexicalPronunciations.filter(word=>word.source===16),fallbackWrites=fallback.map(word=>({word:word.word,phones:Array.from({length:word.phones.length},(_,i)=>word.phones.charCodeAt(i))}));
  assert.deepEqual(events.filter(event=>event.call===18&&event.caller===0x121984&&event.flags===16).map(event=>{assert.equal(event.status,0);assert.equal(event.auxiliary,16);return {word:event.text,phones:event.phones};}),fallbackWrites,'原词典分段回退写回不一致');
  if(fallbackTrace)assert.deepEqual(events.filter(event=>event.call===22).map(event=>({text:event.text,status:event.status,ids:event.status===0?event.phones:null})),fallback.flatMap(word=>word.fallback.queries.map(query=>({text:query.text,status:query.status|0,ids:query.ids}))),'原词典回退查询次序或首候选不一致');
  const crf=result.pronunciations.filter(word=>word.source===22).map(word=>({word:word.word,phones:[...word.phones].map(phone=>phone.charCodeAt(0))}));
  assert.deepEqual(events.filter(event=>event.call===18&&event.caller===0x1a3de5).map(event=>{assert.equal(event.status,0);assert.equal(event.flags,22);assert.equal(event.auxiliary,22);return {word:event.text,phones:event.phones};}),crf,'原CRF写回不一致');
  const rnn=result.pronunciations.filter(word=>word.source===21).map(word=>({word:word.word,phones:Array.from({length:word.phones.length},(_,i)=>word.phones.charCodeAt(i))}));
  assert.deepEqual(events.filter(event=>event.call===18&&[0x12cf07,0x12ce26].includes(event.caller)).map(event=>{assert.equal(event.status,0);assert.equal(event.flags,21);assert.equal(event.auxiliary,21);return {word:event.text,phones:event.phones};}),rnn,'原RNN写回不一致');
  if(rnnTrace){
    const calls=result.pronunciations.filter(word=>word.model?.kind==='rnn'&&word.model.modelIds!==undefined);let at=0,pending=[];
    for(const event of events){
      if(event.call===20)pending.push(event);
      if(event.call!==21)continue;
      const word=calls[at++];assert.ok(word,'原RNN结束事件多出');assert.equal(event.text,word.word);assert.equal(event.status,0);assert.equal(event.lex,1);assert.equal(event.flags,word.source??1);
      assert.deepEqual(Array.from({length:event.scope.length},(_,i)=>event.scope.charCodeAt(i)),word.model.modelIds,'原RNN模型输入不一致');assert.deepEqual(event.phones,Array.from({length:word.phones.length},(_,i)=>word.phones.charCodeAt(i)),'原RNN结束音素不一致');
      assert.deepEqual(pending.map(item=>({matched:Boolean(item.flags),mode:item.lex,left:item.phones,right:Array.from({length:item.scope.length},(_,i)=>item.scope.charCodeAt(i))})),word.model.comparisons.map(item=>({matched:item.matched,mode:0,left:word.model.modelIds,right:item.ids})),'原RNN候选原序或比较不一致');pending=[];
    }
    assert.equal(at,calls.length,'原RNN结束事件缺少');assert.equal(pending.length,0,'原RNN比较未闭合');
  }
  const quote=readQuoteChainReference(directory);assert.equal(quote.length,1);const actual=quote[0].before.filter(word=>word.kind===0&&word.pronNonempty).map(word=>word.pronCodes),mapped=mapNativeKindPronunciations(result,loadNativePhoneMapping(models)).map(word=>word.ids);assert.deepEqual(actual,mapped,'原最终后端音素不一致');
  console.log(JSON.stringify({words:result.words.length,attributes:attributes.length,rewrites:writes.length,crfRewrites:crf.length,rnnRewrites:rnn.length,rnnTrace,fallbackTrace,fallbackRewrites:fallback.length,matched:true,scope:'同次POS/FCS属性/写回/后端；未据此验收任意韵律或音频等价'}));
}catch(error){console.error(error.message);process.exitCode=1;}
