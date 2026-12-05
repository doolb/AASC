/** 对照隔离原词对象及编码器输入；不打印音素、张量或模型内容。 */
import fs from 'node:fs';import path from 'node:path';import {readReferenceCapture} from './reference_compare.mjs';import {readQuoteChainReference} from './quote_chain_reference.mjs';
export function assertNativeEncoderReference(directory,native){
  const quote=readQuoteChainReference(directory);if(quote.length!==1)throw new Error('原韵律入口段数不一致');const words=quote[0].before.filter((word)=>word.kind===0);
  if(words.length!==1||!words[0].pronNonempty||JSON.stringify(words[0].pronCodes)!==JSON.stringify(native.backendIds))throw new Error('原词对象后端音素不一致');
  assertNativeEncoderTensors(directory,native);
}
/** 单独核验同一原会话中的编码器编号与速度张量。 */
export function assertNativeEncoderTensors(directory,native){
  const capture=readReferenceCapture(directory,{requireComplete:true});if(capture.chunks.length!==1||JSON.stringify(capture.chunks[0])!==JSON.stringify(native.ids))throw new Error('原编码器音素输入不一致');
  const matches=fs.readdirSync(directory).filter((name)=>/^s\d+-r\d+-i\d+\.json$/u.test(name)).map((name)=>({name,meta:JSON.parse(fs.readFileSync(path.join(directory,name),'utf8'))})).filter((item)=>item.meta.name==='speed_ratios');
  if(matches.length!==1)throw new Error('原编码器速度张量缺失或不唯一');const {name,meta}=matches[0];
  const inputName=name.replace(/-i\d+\.json$/u,'-i00.json'),input=JSON.parse(fs.readFileSync(path.join(directory,inputName),'utf8'));
  if(input.name!=='inputs'||input.type!==6||JSON.stringify(input.shape)!==JSON.stringify([1,native.ids.length])||input.bytes!==native.ids.length*4)throw new Error('原速度张量与编码器输入会话或运行不一致');
  if(meta.type!==1||JSON.stringify(meta.shape)!==JSON.stringify([1,native.ids.length])||meta.bytes!==native.ids.length*4)throw new Error('原编码器速度张量格式不一致');
  const bytes=fs.readFileSync(path.join(directory,name.replace(/\.json$/u,'.bin')));if(bytes.length!==meta.bytes)throw new Error('原编码器速度张量长度不一致');
  const speeds=Array.from({length:bytes.length/4},(_,i)=>bytes.readFloatLE(i*4));if(JSON.stringify(speeds)!==JSON.stringify(native.speedRatios))throw new Error('原编码器速度张量不一致');
}
