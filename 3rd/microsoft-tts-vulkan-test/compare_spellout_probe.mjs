/** 逐项比较本机独立拼读器与原函数直接探针。 */
import path from 'node:path';import {fileURLToPath} from 'node:url';
import {readReferenceCapture} from './reference_compare.mjs';import {readSpelloutProbe} from './spellout_probe_reference.mjs';
import {loadNativeSpellout,createNativeSpelloutConverter} from './native_spellout.mjs';import {loadNativePhoneConverter} from './native_phone_converter.mjs';
try{
  if(!process.argv[2])throw new Error('请提供隔离参考目录');const dir=path.resolve(process.argv[2]);readReferenceCapture(dir,{requireComplete:true});
  const models=path.resolve(process.argv[3]||path.join(path.dirname(fileURLToPath(import.meta.url)),'../tts-server/models/extracted'));
  const ref=readSpelloutProbe(dir),spell=loadNativeSpellout(models),phones=loadNativePhoneConverter(models,'EnUS');if(!spell||!phones||!spell.firstEmptyCode)throw new Error('缺少原拼读资源或空读音条目');
  const converter=createNativeSpelloutConverter(spell,phones.lookup('&')),empty=String.fromCharCode(spell.firstEmptyCode),unknown=String.fromCharCode(0xffff);
  const edges=[['AI',385],['A'+unknown+'B',385],[unknown+'A'+unknown,385],...Array.from({length:5},(_,i)=>['A',i]),['W',1],['AI',4],['AI',5],['AI',6],['A'.repeat(200),385],['A'+empty+'B',385],[empty+'A',385],['A'+empty,385],['ABCDEFGHIJKLMNOPQRSTUVWXYZ',385],[unknown,0],[empty,0],[empty+'A',0],['AI',0],['',0]];
  if(edges.length!==22||ref.length!==65536+edges.length)throw new Error('原拼读样本数量不一致');
  for(let i=0;i<ref.length;i++){
    const [text,capacity]=i<65536?[String.fromCharCode(i),385]:edges[i-65536],actual=converter.convert(text,capacity),expected=ref[i];
    if(actual.status!==expected.status||JSON.stringify(actual.ids)!==JSON.stringify(expected.ids))throw new Error(`原拼读结果不一致：样本 ${i}`);
  }
  console.log(JSON.stringify({cases:ref.length,entries:spell.size,matched:true,scope:'原拼读码元、空项及受限多字符容量；缩写触发条件、完整韵律和生产验收未覆盖'}));
}catch(error){console.error(error.message);process.exitCode=1;}
