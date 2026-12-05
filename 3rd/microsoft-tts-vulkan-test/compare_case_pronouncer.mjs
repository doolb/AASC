/** 与同次原大小写片段及最终发音比较，不输出音素或捕获内容。 */
import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';
import {readReferenceCapture} from './reference_compare.mjs';import {readCasePronunciationReference} from './case_pronunciation_reference.mjs';import {loadNativeCasePronouncer} from './native_case_pronouncer.mjs';
try{
  if(!process.argv[2])throw new Error('请提供隔离参考目录');const dir=path.resolve(process.argv[2]);readReferenceCapture(dir,{requireComplete:true});
  const models=path.resolve(process.argv[3]||path.join(path.dirname(fileURLToPath(import.meta.url)),'../tts-server/models/extracted'));
  const request=JSON.parse(fs.readFileSync(path.join(dir,'request.json'),'utf8'));if(request.voice!=='Microsoft Xiaoxiao'||request.speed!==0)throw new Error('仅覆盖晓晓默认语速');
  const native=loadNativeCasePronouncer(models).prepare(request.text),events=readCasePronunciationReference(dir),fragments=events.filter((item)=>item.call===5);
  if(fragments.length!==native.fragments.length)throw new Error('原大小写片段数量不一致');
  for(let i=0;i<fragments.length;i++)if(fragments[i].status!==0||fragments[i].text!==native.fragments[i].token||JSON.stringify(fragments[i].phones)!==JSON.stringify(native.fragments[i].phones))throw new Error(`原大小写片段不一致：${i}`);
  const combined=events.filter((item)=>item.call===4&&item.status===0);if(combined.length!==1||JSON.stringify(combined[0].phones)!==JSON.stringify(native.phones))throw new Error('原大小写最终发音不一致');
  console.log(JSON.stringify({characters:request.text.length,fragments:fragments.length,phones:native.phones.length,matched:true,scope:'完整匹配的受限英文大小写片段与原提供者输出；请求词链、完整韵律与生产验收未覆盖'}));
}catch(error){console.error(error.message);process.exitCode=1;}
