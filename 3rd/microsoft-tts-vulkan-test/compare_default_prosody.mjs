/** 同次原0dd1ec入口/出口与独立默认对象构造逐字段比较。 */
import fs from'node:fs';import path from'node:path';import{fileURLToPath}from'node:url';import assert from'node:assert/strict';
import{readReferenceCapture}from'./reference_compare.mjs';import{readPunctuationChainReference}from'./punctuation_chain_reference.mjs';import{loadNativeHanContextEncoder}from'./native_han_context_encoder.mjs';
try{
 const normalized=process.argv.includes('--normalized'),args=process.argv.slice(2).filter(value=>value!=='--normalized');
 if(!args[0])throw new Error('请提供标点阶段原参考目录');const directory=path.resolve(args[0]),models=path.resolve(args[1]??path.join(path.dirname(fileURLToPath(import.meta.url)),'../tts-server/models/extracted'));
 const request=JSON.parse(fs.readFileSync(path.join(directory,'request.json'),'utf8'));if(request.speed!==0||request.voice!=='Microsoft Xiaoxiao')throw new Error('仅覆盖默认晓晓单段');
 const capture=readReferenceCapture(directory,{requireComplete:true}),calls=readPunctuationChainReference(directory);assert.equal(capture.chunks.length,1);assert.equal(calls.length,1);assert.equal(calls[0].status,0);
 const encoder=loadNativeHanContextEncoder(models),result=normalized?encoder.prepareNormalized(request.text):encoder.prepare(request.text);assert.deepEqual(calls[0].options,result.punctuationOptions,'原标点配置不一致');assert.deepEqual(calls[0].before,result.punctuationEntry,'原标点入口对象不一致');assert.deepEqual(calls[0].after,result.punctuationAfter,'原标点状态输出不一致');
 console.log(JSON.stringify({words:result.words.length,entryFields:result.punctuationEntry.length*12,matched:true,scope:'默认普通中文标点阶段完整入口/出口；其他模式与完整规范化未验收'}));
}catch(error){console.error(error.message);process.exitCode=1;}
