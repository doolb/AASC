/** 同次原请求核验完整独立分段、来源、各段韵律、上下文发音及全部模型输入。 */
import fs from'node:fs';import path from'node:path';import{fileURLToPath}from'node:url';import assert from'node:assert/strict';import{spawnSync}from'node:child_process';
import{loadNativePlainRequestEncoder}from'./native_plain_request_encoder.mjs';
import{readInputRawReference}from'./input_raw_reference.mjs';import{readQuoteChainReference}from'./quote_chain_reference.mjs';
import{readPunctuationChainReference}from'./punctuation_chain_reference.mjs';import{readToneGroupReference}from'./tone_group_reference.mjs';
import{readCasePronunciationReference}from'./case_pronunciation_reference.mjs';import{assertNativeEncoderChunks}from'./native_encoder_reference.mjs';
const project=path.dirname(fileURLToPath(import.meta.url));
export function compareNativePlainRequest(directory,models=path.join(project,'../tts-server/models/extracted'),encoder=null){
 directory=path.resolve(directory);models=path.resolve(models);
 const request=JSON.parse(fs.readFileSync(path.join(directory,'request.json'),'utf8'));
 if(request.voice!=='Microsoft Xiaoxiao'||request.speed!==0)throw new Error('仅覆盖默认晓晓plain请求');
 for(const [script,args]of[['compare_sentence_producer.mjs',[]],['compare_kind_raw_pipeline.mjs',['--plain-request']]]){
  const upstream=spawnSync(process.execPath,[path.join(project,script),directory,models,...args],{encoding:'utf8',timeout:120000,maxBuffer:1024*1024});
  if(upstream.status!==0||JSON.parse(upstream.stdout).matched!==true)throw new Error(`原请求上游对照失败：${script} ${upstream.stderr.trim()}`);
 }
 const native=(encoder??loadNativePlainRequestEncoder(models)).prepare(request.text),segments=native.segments;
 assert.deepEqual(readInputRawReference(directory),segments.map(segment=>segment.text),'原消费段文本不一致');
 const quotes=readQuoteChainReference(directory),punctuation=readPunctuationChainReference(directory);
 assert.equal(quotes.length,segments.length);assert.equal(punctuation.length,segments.length);
 for(let index=0;index<segments.length;index++){
  const n=segments[index],q=quotes[index],p=punctuation[index];
  assert.deepEqual(q.before.map(({pronCodes,...word})=>word),n.prosodyBeforeQuote,`原第${index}段韵律入口不一致`);
  assert.deepEqual(q.before.filter(word=>word.kind===0&&word.pronNonempty).map(word=>word.pronCodes),n.words.map(word=>word.backendIds),`原第${index}段后端不一致`);
  assert.equal(p.status,0);assert.deepEqual(p.options,n.punctuationOptions);assert.deepEqual(p.before,n.punctuationEntry);assert.deepEqual(p.after,n.punctuationAfter);
 }
 assert.deepEqual(readToneGroupReference(directory,{allowEmpty:true}),segments.flatMap(segment=>segment.toneGroups));
 assert.deepEqual(readCasePronunciationReference(directory).filter(event=>event.call===19).map(event=>{assert.equal(event.status,0);return{text:event.text,attribute:event.flags,value:event.lex===0?Number(event.scope):event.scope};}),segments.flatMap(segment=>segment.fcsAttributes));
 assertNativeEncoderChunks(directory,segments);
 return{segments:segments.length,codeUnits:request.text.length,encoderIds:segments.reduce((sum,segment)=>sum+segment.ids.length,0),matched:true,scope:'原plain请求独立DOM/分段、来源、完整POS、类别、发音/默认韵律/变调及逐段编号和速度张量；未覆盖结构与音频差异仍需继续复刻'};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{if(!process.argv[2])throw new Error('请提供同次完整参考目录');console.log(JSON.stringify(compareNativePlainRequest(process.argv[2],process.argv[3])));}
 catch(error){console.error(error.message);process.exitCode=1;}
}
