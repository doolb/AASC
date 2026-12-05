/** 对照原混语词典受控大小写查询，不导出资源或原发音。 */
import path from 'node:path';import {fileURLToPath} from 'node:url';
import {readMixlingualProbe,mixlingualProbeWord} from './mixlingual_probe_reference.mjs';
import {loadNativeMixlingualLexicon} from './native_mixlingual_lexicon.mjs';
try{
  if(!process.argv[2])throw new Error('请提供隔离参考目录');
  const directory=path.resolve(process.argv[2]),models=path.resolve(process.argv[3]||path.join(path.dirname(fileURLToPath(import.meta.url)),'../tts-server/models/extracted'));
  const cases=readMixlingualProbe(directory),lexicon=loadNativeMixlingualLexicon(models);if(!lexicon)throw new Error('缺少本机混语词典');
  let found=0;for(let index=0;index<cases.length;index++){
    const actual=lexicon.lookup(mixlingualProbeWord(index)),expected=cases[index].status===0?cases[index].ids:null;
    if(JSON.stringify(actual)!==JSON.stringify(expected))throw new Error(`混语词典第 ${index} 项与原 DLL 不一致`);
    if(actual!==null)found++;
  }
  console.log(JSON.stringify({cases:cases.length,found,matched:true,scope:'原混语词典单/双 ASCII 字母大小写查询；完整语音链和生产验收未覆盖'}));
}catch(error){console.error(error.message);process.exitCode=1;}
