/** 将独立生产器与真实DOM游标、原接口及最终输入文本逐项比较。 */
import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';
import {readReferenceCapture} from './reference_compare.mjs';import {readSentenceProducerReference} from './sentence_producer_reference.mjs';import {readInputRawReference} from './input_raw_reference.mjs';
import {loadNativeSentenceLanguage} from './native_sentence_language.mjs';import {createNativePlainSentenceProducer} from './native_sentence_producer.mjs';
const methods=[0x148520,0x148680,0x148820,0x148830,0x148850,0x1484d0,0x148840],none=0xffffffff;
try{
 if(!process.argv[2])throw new Error('请提供同次原参考目录');const directory=path.resolve(process.argv[2]),models=path.resolve(process.argv[3]||path.join(path.dirname(fileURLToPath(import.meta.url)),'../tts-server/models/extracted'));
 readReferenceCapture(directory,{requireComplete:true});const reference=readSentenceProducerReference(directory),raw=readInputRawReference(directory),options=loadNativeSentenceLanguage(models);
 const request=JSON.parse(fs.readFileSync(path.join(directory,'request.json'),'utf8'));
 const producer=createNativePlainSentenceProducer(request.text,options),observed=[];
 if(JSON.stringify(producer.nodes)!==JSON.stringify(reference[0].nodes))throw new Error('原plain DOM节点及XML文本变换不一致');
 for(const record of reference){
  if(JSON.stringify(record.methods)!==JSON.stringify(methods)||record.before.oldInterface!==1||record.before.alternate!==0||record.after.oldInterface!==1||record.after.alternate!==0||!record.output)throw new Error('原生产器实际接口尚未覆盖');
  const before=producer.state(),node=producer.nodes[before.index],begin={oldInterface:1,alternate:0,kind:node?.kind??none,length:node?.length??0,offset:before.offset,breakFlag:before.breakFlag};
  if(JSON.stringify(begin)!==JSON.stringify(record.before)||JSON.stringify(before.index<0?[]:producer.nodes.slice(before.index))!==JSON.stringify(record.nodes))throw new Error(`原生产器入口不一致：${record.call}`);
  const result=producer.next(),after=result.after,endNode=producer.nodes[after.index],end={oldInterface:1,alternate:0,kind:endNode?.kind??none,length:endNode?.length??0,offset:after.offset,breakFlag:after.breakFlag};
  const afterIndex=after.index<0?-1:after.index-before.index;
  if(result.status!==record.status||JSON.stringify(end)!==JSON.stringify(record.after)||afterIndex!==record.afterIndex||record.afterSame!==(before.index===after.index))throw new Error(`原生产器出口不一致：${record.call}`);
  if(result.status===0&&result.text.length)observed.push(result.text);
 }
 if(JSON.stringify(observed)!==JSON.stringify(raw))throw new Error('原生产器消费文本段不一致');
 console.log(JSON.stringify({calls:reference.length,segments:raw.length,codeUnits:raw.reduce((sum,text)=>sum+text.length,0),matched:true,scope:'晓晓实际plain DOM的0d7d40游标及最终原始文本段；完整前端/服务另验收'}));
}catch(error){console.error(error.message);process.exitCode=1;}
