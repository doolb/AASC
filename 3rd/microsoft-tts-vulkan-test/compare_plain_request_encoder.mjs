import{readInitialSilenceReference}from'./initial_silence_reference.mjs';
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
  assert.deepEqual(q.groups,n.prosodyQuoteRanges,`原第${index}段引号范围不一致`);assert.deepEqual(q.after.map(({pronCodes,...word})=>word),n.prosodyAfterQuote,`原第${index}段引号出口不一致`);
  assert.deepEqual(q.before.filter(word=>word.kind===0&&word.pronNonempty).map(word=>word.pronCodes),n.words.map(word=>word.backendIds),`原第${index}段后端不一致`);
  assert.ok([0,1].includes(p.status));assert.deepEqual(p.options,n.punctuationOptions);assert.deepEqual(p.before,n.punctuationEntry);assert.deepEqual(p.after,n.punctuationAfter);
 }
 assert.deepEqual(readToneGroupReference(directory,{allowEmpty:true}),segments.flatMap(segment=>segment.toneGroups));
 assert.deepEqual(readCasePronunciationReference(directory).filter(event=>event.call===19).map(event=>{assert.equal(event.status,0);return{text:event.text,attribute:event.flags,value:event.lex===0?Number(event.scope):event.scope};}),segments.flatMap(segment=>segment.fcsAttributes));
 const manifest=JSON.parse(fs.readFileSync(path.join(directory,'capture-complete.json'),'utf8'));
 if(manifest.initialSilenceTrace){
  const stages=readInitialSilenceReference(directory),freshIdx=stages.map((stage,index)=>stage.ready===0&&stage.pending===0&&stage.aux===0?index:-1).filter(index=>index>=0),fields=({kind,skip,pronPointer,language,text})=>({kind,skip,pronPointer,language,text});
  assert.equal(freshIdx.length,segments.length,'原首次静音调用段数不一致');
  for(let index=0;index<segments.length;index++){
   const startIdx=freshIdx[index],endIdx=index+1<freshIdx.length?freshIdx[index+1]:stages.length,segStages=stages.slice(startIdx,endIdx),n=segments[index];
   assert.equal(segStages.length,4,`原第${index}段0fb704调用次数不是4次`);
   const [s0,s1,s2,s3]=segStages;
   assert.equal(s0.mode,0);assert.equal(s0.status,0);
   if(n.silenceConfig){assert.equal(s0.config.start,n.silenceConfig.start);assert.deepEqual(s0.config.values,n.silenceConfig.values);}
   else {assert.equal(s0.config.start,100);assert.equal(s0.config.values[7],350);}
   assert.deepEqual(s0.before.map(fields),n.initialSilenceInput,'原首次静音实际候选字段不一致');
   const afterInitial=[...n.initialSilenceInput];
   for(const pos of (n.stage0Silences??[n.initialSilenceIndex]))afterInitial.splice(pos,0,{kind:3,skip:1,pronPointer:1,language:2052,text:' '});
   assert.deepEqual(s0.after.map(fields),afterInitial,'原首停顿插入位置或词链不一致');
   // stage 1 (定级前) 与 stage 3 (pending=0) 均不得插入新静音词。
   assert.equal(s1.mode,0);assert.equal(s1.status,0);assert.equal(s1.ready,1);assert.equal(s1.pending,1);
   assert.deepEqual(s1.after,s1.before,`原第${index}段第2次静音调用出现意外插入`);
   // stage 2 (句尾定级后) 严格核验每个后续静音词的精确插入位置与配置。
   assert.equal(s2.mode,0);assert.equal(s2.status,0);assert.equal(s2.ready,1);assert.equal(s2.pending,1);
   if(n.silenceConfig){assert.equal(s2.config.start,n.silenceConfig.start);assert.deepEqual(s2.config.values,n.silenceConfig.values);}
   assert.deepEqual(s2.before.map(fields),afterInitial,`原第${index}段第3次静音入口词链不一致`);
   assert.ok(Array.isArray(n.subsequentSilences),`原第${index}段缺少独立后续静音投影`);
   const expectedStage2=[...afterInitial];
   for(const silence of n.subsequentSilences)expectedStage2.splice(silence.index,0,{kind:3,skip:1,pronPointer:1,language:2052,text:' '});
   assert.deepEqual(s2.after.map(fields),expectedStage2,`原第${index}段后续静音插入位置不一致`);
   assert.equal(s3.mode,0);assert.equal(s3.status,0);assert.equal(s3.ready,1);assert.equal(s3.pending,0);
   assert.deepEqual(s3.after,s3.before,`原第${index}段第4次静音调用出现意外插入`);
  }
 }
 assertNativeEncoderChunks(directory,segments);
 return{segments:segments.length,codeUnits:request.text.length,encoderIds:segments.reduce((sum,segment)=>sum+segment.ids.length,0),matched:true,scope:'原plain请求独立DOM/分段、来源、完整POS、类别、发音/默认韵律/变调、首/后续静音位置与时长及逐段编号和速度张量；复杂结构/锁与音频差异继续复刻'};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{if(!process.argv[2])throw new Error('请提供同次完整参考目录');console.log(JSON.stringify(compareNativePlainRequest(process.argv[2],process.argv[3])));}
 catch(error){console.error(error.message);process.exitCode=1;}
}
