/** 与隔离原DLL比较全部非NUL码元和人工文本。 */
import path from 'node:path';
import {readReferenceCapture} from './reference_compare.mjs';
import {readInputPrepareReference} from './input_prepare_reference.mjs';
import {mapNativeInputCodeUnit,replaceNativeHanSpaces,prepareNativeInputText} from './native_input_prepare.mjs';
try {
  if(!process.argv[2])throw new Error('请提供隔离参考目录');
  const directory=path.resolve(process.argv[2]);readReferenceCapture(directory,{requireComplete:true});
  const reference=readInputPrepareReference(directory),opts={additionalMappingsAbsent:true};
  for(let code=1;code<=65535;code++){
    const mapped=reference.map.readUInt16LE(4+(code-1)*4),spaced=reference.map.readUInt16LE(6+(code-1)*4);
    if(mapNativeInputCodeUnit(code,opts)!==mapped || replaceNativeHanSpaces('一'+String.fromCharCode(code)+'丁').charCodeAt(1)!==spaced)throw new Error(`原输入码元映射不一致：${code}`);
  }
  let overlength=0;
  for(let index=0;index<reference.samples.length;index++){
    const {source,result,status}=reference.samples[index];
    if(source.length>500){
      overlength++;
      const mapped=String.fromCharCode(...Array.from({length:source.length},(_,i)=>mapNativeInputCodeUnit(source.charCodeAt(i),opts)));
      if(status!==-2147418113 || mapped!==result)throw new Error(`原输入长度边界不一致：${index}`);
      continue;
    }
    if(status!==1 || prepareNativeInputText(source,opts)!==result)throw new Error(`原输入文本转换不一致：${index}`);
  }
  console.log(JSON.stringify({codeUnits:65535,samples:reference.samples.length,overlength,matched:true,
    scope:'无附加映射的普通输入前置处理；不代表完整前端'}));
}catch(error){console.error(error.message);process.exitCode=1;}
