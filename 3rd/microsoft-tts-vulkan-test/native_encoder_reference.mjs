/** 对照隔离原词对象及编码器输入；不打印音素、张量或模型内容。 */
import fs from 'node:fs';import path from 'node:path';import {readReferenceCapture} from './reference_compare.mjs';import {readQuoteChainReference} from './quote_chain_reference.mjs';
export function assertNativeEncoderReference(directory,native){
  const quote=readQuoteChainReference(directory);if(quote.length!==1)throw new Error('原韵律入口段数不一致');const words=quote[0].before.filter((word)=>word.kind===0);
  if(words.length!==1||!words[0].pronNonempty||JSON.stringify(words[0].pronCodes)!==JSON.stringify(native.backendIds))throw new Error('原词对象后端音素不一致');
  assertNativeEncoderTensors(directory,native);
}
/** 单独核验同一原会话中的编码器编号与速度张量。 */
export function assertNativeEncoderTensors(directory,native){assertNativeEncoderChunks(directory,[native]);}
/** 全部段逐次核对原音素和速度；不能拼平后忽略边界或调换后段。 */
export function assertNativeEncoderChunks(directory,natives){
  const capture=readReferenceCapture(directory,{requireComplete:true});
  if(!Array.isArray(natives)||!natives.length||JSON.stringify(capture.chunks)!==JSON.stringify(natives.map(native=>native.ids)))throw new Error('原编码器音素输入不一致');
  const matches=fs.readdirSync(directory).filter(name=>/^s\d+-r\d+-i\d+\.json$/u.test(name)).map(name=>({name,meta:JSON.parse(fs.readFileSync(path.join(directory,name),'utf8'))})).filter(item=>item.meta.name==='speed_ratios').sort((a,b)=>Number(/-r(\d+)/u.exec(a.name)[1])-Number(/-r(\d+)/u.exec(b.name)[1]));
  if(matches.length!==natives.length)throw new Error('原编码器速度张量缺失或不唯一');
  const seen=new Set();
  for(let index=0;index<matches.length;index++){
    const {name,meta}=matches[index],native=natives[index],key=/^(s\d+-r\d+)-i/u.exec(name)[1];
    if(seen.has(key))throw new Error('原编码器速度张量重复');seen.add(key);
    const inputName=name.replace(/-i\d+\.json$/u,'-i00.json'),input=JSON.parse(fs.readFileSync(path.join(directory,inputName),'utf8'));
    if(input.name!=='inputs'||input.type!==6||JSON.stringify(input.shape)!==JSON.stringify([1,native.ids.length])||input.bytes!==native.ids.length*4)throw new Error('原速度张量与编码器输入会话或运行不一致');
    const inputBytes=fs.readFileSync(path.join(directory,inputName.replace(/\.json$/u,'.bin')));
    if(inputBytes.length!==input.bytes||JSON.stringify(Array.from({length:inputBytes.length/4},(_,i)=>inputBytes.readInt32LE(i*4)))!==JSON.stringify(native.ids))throw new Error('原速度张量与段落顺序不一致');
    if(meta.type!==1||JSON.stringify(meta.shape)!==JSON.stringify([1,native.ids.length])||meta.bytes!==native.ids.length*4)throw new Error('原编码器速度张量格式不一致');
    const bytes=fs.readFileSync(path.join(directory,name.replace(/\.json$/u,'.bin')));if(bytes.length!==meta.bytes)throw new Error('原编码器速度张量长度不一致');
    const speeds=Array.from({length:bytes.length/4},(_,i)=>bytes.readFloatLE(i*4));if(JSON.stringify(speeds)!==JSON.stringify(native.speedRatios))throw new Error('原编码器速度张量不一致');
  }
}
