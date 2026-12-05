/** 对照同次原 DLL 混语查询；只输出统计，不输出模型或捕获内容。 */
import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';
import {readCasePronunciationReference} from './case_pronunciation_reference.mjs';
import {loadNativeMixlingualLexicon} from './native_mixlingual_lexicon.mjs';
try{
  if(!process.argv[2])throw new Error('请提供隔离参考目录');
  const directory=path.resolve(process.argv[2]),models=path.resolve(process.argv[3]||path.join(path.dirname(fileURLToPath(import.meta.url)),'../tts-server/models/extracted'));
  const request=JSON.parse(fs.readFileSync(path.join(directory,'request.json'),'utf8'));
  const events=readCasePronunciationReference(directory).filter((item)=>item.call===11&&item.text===request.text);
  if(events.length!==1||![0,1].includes(events[0].status)||events[0].flags!==80||events[0].auxiliary!==2052)throw new Error('原混语查询不唯一或状态未覆盖');
  const lexicon=loadNativeMixlingualLexicon(models);if(!lexicon)throw new Error('缺少本机混语词典');
  const actual=lexicon.lookup(request.text),expected=events[0].status===0?events[0].phones:null;
  if(JSON.stringify(actual)!==JSON.stringify(expected))throw new Error('混语词典查询与原 DLL 不一致');
  console.log(JSON.stringify({characters:request.text.length,found:actual!==null,phones:actual?.length??0,matched:true,scope:'单次混语范围与属性 80 查询；完整语音链和生产验收未覆盖'}));
}catch(error){console.error(error.message);process.exitCode=1;}
