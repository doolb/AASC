/** 与同次隔离参考核验受限英文词典候选、原词对象及声学输入。 */
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {readPronMapReference} from './pron_map_reference.mjs';
import {assertNativeEncoderReference} from './native_encoder_reference.mjs';
import {loadNativeEnglishWordEncoder} from './native_english_word_encoder.mjs';
import {readCasePronunciationReference} from './case_pronunciation_reference.mjs';
import {loadNativeCompoundPronouncer} from './native_compound_pronouncer.mjs';
try{
  const args=process.argv.slice(2),compound=args.includes('--compound'),sourceTrace=args.includes('--source-trace'),positional=args.filter(value=>!['--compound','--source-trace'].includes(value));
  if(compound&&sourceTrace)throw new Error('请选择一种源发音参考格式');
  if(!positional[0])throw new Error('请提供隔离参考目录');
  const directory=path.resolve(positional[0]);
  const models=path.resolve(positional[1]||path.join(path.dirname(fileURLToPath(import.meta.url)),'../tts-server/models/extracted'));
  const request=JSON.parse(fs.readFileSync(path.join(directory,'request.json'),'utf8'));
  if(request.voice!=='Microsoft Xiaoxiao'||request.speed!==0)throw new Error('仅覆盖晓晓默认语速');
  const native=loadNativeEnglishWordEncoder(models).prepare(request.text);
  if(compound){
    const events=readCasePronunciationReference(directory).filter(event=>event.call===15&&event.text===request.text&&event.status===0);
    const combined=loadNativeCompoundPronouncer(models)?.prepare(request.text);
    if(events.length!==1||combined?.status!==0||JSON.stringify(combined.phones)!==JSON.stringify(events[0].phones))throw new Error('独立复合词原始组合与原版不一致');
  }else if(sourceTrace){
    const trace=readCasePronunciationReference(directory);
    if(native.sourceIds===undefined){
      const events=trace.filter(event=>event.call===11&&event.text===request.text);
      if(events.length!==1||events[0].status!==0||events[0].flags!==80||JSON.stringify(native.backendIds)!==JSON.stringify(events[0].phones))throw new Error('独立混语委托与原精确查询不一致');
    }else{
      const events=trace.filter(event=>event.call===8&&event.text===request.text&&event.status===0);
      if(events.length!==1||String.fromCharCode(...native.sourceIds)!==events[0].scope||JSON.stringify(native.backendIds)!==JSON.stringify(events[0].phones))throw new Error('独立源发音或后端码与原词映射不一致');
    }
  }else{
    const reference=readPronMapReference(directory);
    if(!reference.cross||JSON.stringify(native.sourceIds)!==JSON.stringify(reference.source)||JSON.stringify(native.backendIds)!==JSON.stringify(reference.target))throw new Error('独立英文候选或后端转换与同次原参考不一致');
  }
  assertNativeEncoderReference(directory,native);
  console.log(JSON.stringify({characters:request.text.length,sourcePhones:native.sourceIds?.length??null,backendPhones:native.backendIds.length,encoderIds:native.ids.length,matched:true,scope:'受限 ASCII 英文单词和默认语速；整句切分、规范化、完整韵律和生产验收未覆盖'}));
}catch(error){console.error(error.message);process.exitCode=1;}
