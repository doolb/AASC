/** 与同次原参考比较独立单词音素、第三声和完整编码器输入。 */
import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';
import {readInputRawReference} from './input_raw_reference.mjs';import {assertNativeEncoderReference} from './native_encoder_reference.mjs';import {loadNativeHanWordEncoder} from './native_han_word_encoder.mjs';
try{
  if(!process.argv[2])throw new Error('请提供隔离参考目录');const directory=path.resolve(process.argv[2]),models=path.resolve(process.argv[3]||path.join(path.dirname(fileURLToPath(import.meta.url)),'../tts-server/models/extracted'));
  const request=JSON.parse(fs.readFileSync(path.join(directory,'request.json'),'utf8'));if(request.voice!=='Microsoft Xiaoxiao'||request.speed!==0)throw new Error('仅覆盖晓晓默认语速');
  const raw=readInputRawReference(directory);if(raw.length!==1||raw[0]!==request.text)throw new Error('原请求段落不一致');
  const voice='Microsoft Xiaoxiao (Natural) - Chinese (Simplified, China)',native=loadNativeHanWordEncoder(models,{voice}).prepare(request.text);assertNativeEncoderReference(directory,native);
  console.log(JSON.stringify({characters:request.text.length,backendPhones:native.backendIds.length,encoderIds:native.ids.length,matched:true,scope:'默认语速精确POS/FCS选音、MM轻声及词内第三声；任意文本和生产验收未覆盖'}));
}catch(error){console.error(error.message);process.exitCode=1;}
