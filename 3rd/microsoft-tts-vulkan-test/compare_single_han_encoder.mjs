/** 与同次隔离参考比较独立单汉字后端音素及完整编码器输入。 */
import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';
import {readInputRawReference} from './input_raw_reference.mjs';import {assertNativeEncoderReference} from './native_encoder_reference.mjs';
import {loadNativeSingleHanEncoder} from './native_single_han_encoder.mjs';
try{
  if(!process.argv[2])throw new Error('请提供隔离参考目录');const directory=path.resolve(process.argv[2]),models=path.resolve(process.argv[3]||path.join(path.dirname(fileURLToPath(import.meta.url)),'../tts-server/models/extracted'));
  const request=JSON.parse(fs.readFileSync(path.join(directory,'request.json'),'utf8'));
  if(request.voice!=='Microsoft Xiaoxiao'||request.speed!==0)throw new Error('仅覆盖晓晓默认语速');
  const raw=readInputRawReference(directory);if(raw.length!==1||raw[0]!==request.text)throw new Error('原请求段落不一致');
  const voice='Microsoft Xiaoxiao (Natural) - Chinese (Simplified, China)',native=loadNativeSingleHanEncoder(models,{voice}).prepare(request.text);
  assertNativeEncoderReference(directory,native);
  console.log(JSON.stringify({words:1,backendPhones:native.backendIds.length,encoderIds:native.ids.length,matched:true,scope:'默认语速精确POS/FCS候选单汉字；完整韵律、任意文本与生产验收未覆盖'}));
}catch(error){console.error(error.message);process.exitCode=1;}
