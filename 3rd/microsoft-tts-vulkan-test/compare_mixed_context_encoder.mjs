/** 同次原单段输入至混语完整声学张量；参考不参与独立推理。 */
import fs from'node:fs';import path from'node:path';import{fileURLToPath}from'node:url';import assert from'node:assert/strict';import{spawnSync}from'node:child_process';
import{readCasePronunciationReference}from'./case_pronunciation_reference.mjs';
import{readReferenceCapture}from'./reference_compare.mjs';import{readInputRawReference}from'./input_raw_reference.mjs';import{readQuoteChainReference}from'./quote_chain_reference.mjs';import{readToneGroupReference}from'./tone_group_reference.mjs';
import{readPunctuationChainReference}from'./punctuation_chain_reference.mjs';import{assertNativeEncoderTensors}from'./native_encoder_reference.mjs';import{loadNativeMixedContextEncoder}from'./native_mixed_context_encoder.mjs';
const project=path.dirname(fileURLToPath(import.meta.url));
export function compareNativeMixedContext(directory,models=path.join(project,'../tts-server/models/extracted'),encoder=null){
 directory=path.resolve(directory);models=path.resolve(models);
 const request=JSON.parse(fs.readFileSync(path.join(directory,'request.json'),'utf8'));if(request.voice!=='Microsoft Xiaoxiao'||request.speed!==0)throw new Error('仅覆盖默认晓晓单段');
 readReferenceCapture(directory,{requireComplete:true});assert.deepEqual(readInputRawReference(directory),[request.text],'原输入不是单段');
 const upstream=spawnSync(process.execPath,[path.join(project,'compare_kind_raw_pipeline.mjs'),directory,models,'--mixed-segment'],{encoding:'utf8',timeout:60000,maxBuffer:1024*1024});
 if(upstream.status!==0||JSON.parse(upstream.stdout).matched!==true)throw new Error('独立混语来源、词性及分类与原参考不一致');
 const n=(encoder??loadNativeMixedContextEncoder(models)).prepare(request.text),quotes=readQuoteChainReference(directory);assert.equal(quotes.length,1);
 assert.deepEqual(quotes[0].before.map(({pronCodes,...word})=>word),n.prosodyBeforeQuote,'原默认韵律入口不一致');
 assert.deepEqual(quotes[0].before.filter(word=>word.kind===0&&word.pronNonempty).map(word=>word.pronCodes),n.words.map(word=>word.backendIds),'原混语后端不一致');
 assert.deepEqual(readToneGroupReference(directory,{allowEmpty:n.toneGroups.length===0}),n.toneGroups,'原中文第三声组不一致');
 const punctuation=readPunctuationChainReference(directory);assert.equal(punctuation.length,1);assert.equal(punctuation[0].status,0);
 assert.deepEqual(punctuation[0].options,n.punctuationOptions,'原标点配置不一致');assert.deepEqual(punctuation[0].before,n.punctuationEntry,'原标点入口不一致');assert.deepEqual(punctuation[0].after,n.punctuationAfter,'原标点出口不一致');
 assert.deepEqual(readCasePronunciationReference(directory).filter(event=>event.call===19).map(event=>{assert.equal(event.status,0);return {text:event.text,attribute:event.flags,value:event.lex===0?Number(event.scope):event.scope};}),n.fcsAttributes,'原FCS实际上下文属性不一致');
 assertNativeEncoderTensors(directory,n);
 return {words:n.words.length,encoderIds:n.ids.length,matched:true,scope:'单段混语原来源/分类、后端、默认韵律、变调及声学输入；完整独立断句和生产质量未验收'};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{if(!process.argv[2])throw new Error('请提供同次原参考目录');console.log(JSON.stringify(compareNativeMixedContext(process.argv[2],process.argv[3])));}
 catch(error){console.error(error.message);process.exitCode=1;}
}
