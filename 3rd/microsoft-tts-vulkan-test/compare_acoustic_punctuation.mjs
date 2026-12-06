/** 对照实际原表和原逐次标点/消费；原结果不作为独立输入。 */
import path from'node:path';import{fileURLToPath}from'node:url';import assert from'node:assert/strict';
import{loadNativeAcousticPhones}from'./native_acoustic_phones.mjs';
import{readAcousticPhonesReference}from'./acoustic_punctuation_reference.mjs';
import{readReferenceCapture}from'./reference_compare.mjs';import{readAcousticPunctuationReference}from'./acoustic_punctuation_reference.mjs';import{loadNativeAcousticPunctuation}from'./native_acoustic_punctuation.mjs';
try{
 if(!process.argv[2])throw new Error('请提供同次完整参考目录');const directory=path.resolve(process.argv[2]),models=path.resolve(process.argv[3]||path.join(path.dirname(fileURLToPath(import.meta.url)),'../tts-server/models/extracted'));
 readReferenceCapture(directory,{requireComplete:true});const reference=readAcousticPunctuationReference(directory),native=loadNativeAcousticPunctuation(models);
 assert.deepEqual(readAcousticPhonesReference(directory),loadNativeAcousticPhones(models).rows,'原实际声学名称表不一致');
 for(const event of reference.mappings){assert.equal(event.status,0);assert.deepEqual(event.table,native.table,'原有序映射表不一致');assert.deepEqual(native.map(event.input),{output:event.output,priority:event.priority},'原实际标点映射不一致');}
 for(const event of reference.groups){assert.equal(event.status,0);assert.deepEqual(native.consume(event.words,0),{output:event.output,end:event.after},'原连续标点消费不一致');}
 console.log(JSON.stringify({tableEntries:native.table.length,phoneEntries:loadNativeAcousticPhones(models).rows.length,mappings:reference.mappings.length,groups:reference.groups.length,matched:true,scope:'原0f0350有序表、0f2100实际映射及0f2284连续消费；完整韵律/声学另验收'}));
}catch(error){console.error(error.message);process.exitCode=1;}
