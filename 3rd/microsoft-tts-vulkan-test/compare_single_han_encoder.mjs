/** 与同次隔离参考比较独立单汉字后端音素及完整编码器输入。 */
import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';
import {readReferenceCapture} from './reference_compare.mjs';import {readQuoteChainReference} from './quote_chain_reference.mjs';import {readInputRawReference} from './input_raw_reference.mjs';
import {loadNativeSingleHanEncoder} from './native_single_han_encoder.mjs';
try{
  if(!process.argv[2])throw new Error('请提供隔离参考目录');const directory=path.resolve(process.argv[2]),models=path.resolve(process.argv[3]||path.join(path.dirname(fileURLToPath(import.meta.url)),'../tts-server/models/extracted'));
  const request=JSON.parse(fs.readFileSync(path.join(directory,'request.json'),'utf8'));
  if(request.voice!=='Microsoft Xiaoxiao'||request.speed!==0)throw new Error('仅覆盖晓晓默认语速');
  const raw=readInputRawReference(directory);if(raw.length!==1||raw[0]!==request.text)throw new Error('原请求段落不一致');
  const voice='Microsoft Xiaoxiao (Natural) - Chinese (Simplified, China)',native=loadNativeSingleHanEncoder(models,{voice}).prepare(request.text);
  const quote=readQuoteChainReference(directory);if(quote.length!==1)throw new Error('原韵律入口段数不一致');const words=quote[0].before.filter((word)=>word.kind===0);
  if(words.length!==1||!words[0].pronNonempty||JSON.stringify(words[0].pronCodes)!==JSON.stringify(native.backendIds))throw new Error('原词对象后端音素不一致');
  const capture=readReferenceCapture(directory,{requireComplete:true});if(capture.chunks.length!==1||JSON.stringify(capture.chunks[0])!==JSON.stringify(native.ids))throw new Error('原编码器音素输入不一致');
  const matches=fs.readdirSync(directory).filter((name)=>/^s\d+-r\d+-i\d+\.json$/u.test(name)).map((name)=>({name,meta:JSON.parse(fs.readFileSync(path.join(directory,name),'utf8'))})).filter((item)=>item.meta.name==='speed_ratios');
  if(matches.length!==1)throw new Error('原编码器速度张量缺失或不唯一');const {name,meta}=matches[0];
  if(meta.type!==1||JSON.stringify(meta.shape)!==JSON.stringify([1,native.ids.length])||meta.bytes!==native.ids.length*4)throw new Error('原编码器速度张量格式不一致');
  const bytes=fs.readFileSync(path.join(directory,name.replace(/\.json$/u,'.bin')));if(bytes.length!==meta.bytes)throw new Error('原编码器速度张量长度不一致');
  const speeds=Array.from({length:bytes.length/4},(_,i)=>bytes.readFloatLE(i*4));if(JSON.stringify(speeds)!==JSON.stringify(native.speedRatios))throw new Error('原编码器速度张量不一致');
  console.log(JSON.stringify({words:1,backendPhones:native.backendIds.length,encoderIds:native.ids.length,matched:true,scope:'默认语速单候选单汉字；完整韵律、任意文本与生产验收未覆盖'}));
}catch(error){console.error(error.message);process.exitCode=1;}
