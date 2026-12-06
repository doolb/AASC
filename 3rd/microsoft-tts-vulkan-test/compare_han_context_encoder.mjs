/** 同次原请求核验句内发音、原第三声组与完整声学输入，参考不参与独立构造。 */
import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';import assert from 'node:assert/strict';
import {readReferenceCapture} from './reference_compare.mjs';import {readQuoteChainReference} from './quote_chain_reference.mjs';import {readToneGroupReference} from './tone_group_reference.mjs';import {readInputRawReference} from './input_raw_reference.mjs';
import {loadNativeHanContextEncoder} from './native_han_context_encoder.mjs';import {assertNativeEncoderTensors} from './native_encoder_reference.mjs';
try{
  if(!process.argv[2])throw new Error('请提供同次隔离参考目录');const directory=path.resolve(process.argv[2]),models=path.resolve(process.argv[3]||path.join(path.dirname(fileURLToPath(import.meta.url)),'../tts-server/models/extracted'));
  const request=JSON.parse(fs.readFileSync(path.join(directory,'request.json'),'utf8'));if(request.voice!=='Microsoft Xiaoxiao'||request.speed!==0)throw new Error('仅覆盖晓晓默认语速');
  readReferenceCapture(directory,{requireComplete:true});assert.deepEqual(readInputRawReference(directory),[request.text],'原拆段不一致');
  const native=loadNativeHanContextEncoder(models).prepare(request.text),quotes=readQuoteChainReference(directory);assert.equal(quotes.length,1);
  assert.deepEqual(quotes[0].before.filter(word=>word.kind===0&&word.pronNonempty).map(word=>word.pronCodes),native.words.map(word=>word.backendIds),'原句内后端不一致');
  assert.deepEqual(readToneGroupReference(directory),native.toneGroups,'原第三声组不一致');assertNativeEncoderTensors(directory,native);
  console.log(JSON.stringify({words:native.words.length,characters:request.text.length,encoderIds:native.ids.length,matched:true,scope:'默认普通汉字句链、上下文发音/第三声/一不及声学输入；完整韵律/任意文本未验收'}));
}catch(error){console.error(error.message);process.exitCode=1;}
