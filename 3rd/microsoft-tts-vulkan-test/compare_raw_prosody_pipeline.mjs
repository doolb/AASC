/** 验证请求文本经过原输入映射至韵律入口的同次参考。 */
import fs from 'node:fs';
import path from 'node:path';
import {readInputRawReference} from './input_raw_reference.mjs';
import {readPostOriginReference} from './post_origin_reference.mjs';
import {prepareNativeInputText} from './native_input_prepare.mjs';
import {compareProsodyPipeline} from './compare_prosody_pipeline.mjs';
try{
  if(!process.argv[2])throw new Error('请提供隔离参考目录');
  const directory=path.resolve(process.argv[2]),raw=readInputRawReference(directory),origin=readPostOriginReference(directory);
  const request=JSON.parse(fs.readFileSync(path.join(directory,'request.json'),'utf8'));
  if(raw.length!==1 || origin.length!==1 || typeof request.text!=='string' || request.text!==raw[0])throw new Error('请求文本与原XML文本不一致或包含多段，尚未覆盖');
  if(prepareNativeInputText(raw[0],{additionalMappingsAbsent:true})!==origin[0].source)throw new Error('原输入前置转换与独立重建不一致');
  const result=compareProsodyPipeline(directory,process.argv[3]);
  console.log(JSON.stringify({...result,rawCodeUnits:raw[0].length,
    scope:'普通请求文本至韵律入口词文本；不代表其他XML情况或完整韵律'}));
}catch(error){console.error(error.message);process.exitCode=1;}
