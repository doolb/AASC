/** 关联相同请求的原混语查询、后端词对象与编码器输入。 */
import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';
import {readCasePronunciationReference} from './case_pronunciation_reference.mjs';import {assertNativeEncoderReference} from './native_encoder_reference.mjs';
import {loadNativeMixlingualEncoder} from './native_mixlingual_encoder.mjs';
try{
  if(!process.argv[2]||!process.argv[3])throw new Error('请提供相同请求的词对象和混语追踪参考目录');
  const quote=path.resolve(process.argv[2]),trace=path.resolve(process.argv[3]),models=path.resolve(process.argv[4]||path.join(path.dirname(fileURLToPath(import.meta.url)),'../tts-server/models/extracted'));
  const a=JSON.parse(fs.readFileSync(path.join(quote,'request.json'),'utf8')),b=JSON.parse(fs.readFileSync(path.join(trace,'request.json'),'utf8'));
  if(a.text!==b.text||a.voice!=='Microsoft Xiaoxiao'||b.voice!==a.voice||a.speed!==0||b.speed!==0)throw new Error('两个参考请求不一致或超出范围');
  const events=readCasePronunciationReference(trace).filter((x)=>x.call===11&&x.text===a.text);
  if(events.length!==1||events[0].status!==0||events[0].flags!==80)throw new Error('原混语查询未命中或不唯一');
  const actual=loadNativeMixlingualEncoder(models).prepare(a.text);
  if(JSON.stringify(actual.backendIds)!==JSON.stringify(events[0].phones))throw new Error('原混语查询与独立后端码不一致');
  assertNativeEncoderReference(quote,actual);
  console.log(JSON.stringify({characters:a.text.length,backendPhones:actual.backendIds.length,encoderIds:actual.ids.length,matched:true,
    scope:quote===trace?'同次默认语速单词请求；整句韵律和生产验收未覆盖':'两次相同默认语速单词请求；整句韵律和生产验收未覆盖'}));
}catch(error){console.error(error.message);process.exitCode=1;}
