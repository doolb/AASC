/** 同次原请求核验句内发音、原第三声组与完整声学输入，参考不参与独立构造。 */
import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';import assert from 'node:assert/strict';
import {readReferenceCapture} from './reference_compare.mjs';import {readQuoteChainReference} from './quote_chain_reference.mjs';import {readToneGroupReference} from './tone_group_reference.mjs';import {readInputRawReference} from './input_raw_reference.mjs';
import {loadNativeHanContextEncoder} from './native_han_context_encoder.mjs';import {assertNativeEncoderTensors} from './native_encoder_reference.mjs';
const project=path.dirname(fileURLToPath(import.meta.url));
export function compareNativeHanContext(directory,models=path.join(project,'../tts-server/models/extracted'),encoder=null,{normalized=false}={}){
  directory=path.resolve(directory);models=path.resolve(models);
  const request=JSON.parse(fs.readFileSync(path.join(directory,'request.json'),'utf8'));if(request.voice!=='Microsoft Xiaoxiao'||request.speed!==0)throw new Error('仅覆盖晓晓默认语速');
  readReferenceCapture(directory,{requireComplete:true});assert.deepEqual(readInputRawReference(directory),[request.text],'原拆段不一致');
  const instance=encoder??loadNativeHanContextEncoder(models),native=normalized?instance.prepareNormalized(request.text):instance.prepare(request.text),quotes=readQuoteChainReference(directory);assert.equal(quotes.length,1);
  assert.deepEqual(quotes[0].before.map(({pronCodes,...word})=>word),native.prosodyBeforeQuote,'原标点到引号的完整词状态不一致');
  assert.deepEqual(quotes[0].before.filter(word=>word.kind===0&&word.pronNonempty).map(word=>word.pronCodes),native.words.map(word=>word.backendIds),'原句内后端不一致');
  assert.deepEqual(readToneGroupReference(directory),native.toneGroups,'原第三声组不一致');assertNativeEncoderTensors(directory,native);
  return {words:native.words.length,characters:request.text.length,encoderIds:native.ids.length,matched:true,scope:normalized?'原单段数字/实体规范化、来源链、中文发音/默认韵律/变调及模型输入；独立断句和完整规范化尚未验收':'默认普通汉字句链、上下文发音/标点状态/第三声/一不及声学输入；任意规范化与完整韵律尚未验收'};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{const args=process.argv.slice(2).filter(value=>value!=='--normalized');if(!args[0])throw new Error('请提供同次隔离参考目录');console.log(JSON.stringify(compareNativeHanContext(args[0],args[1],null,{normalized:process.argv.includes('--normalized')})));}
  catch(error){console.error(error.message);process.exitCode=1;}
}
