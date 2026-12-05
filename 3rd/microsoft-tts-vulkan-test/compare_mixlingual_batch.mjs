/** 严格核验原探针推导出的受限混语候选全集及同次原链路。 */
import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';
import {readMixlingualProbe,mixlingualProbeWord} from './mixlingual_probe_reference.mjs';
import {loadNativeMixlingualEncoder} from './native_mixlingual_encoder.mjs';
import {loadNativeEnglishWordEncoder} from './native_english_word_encoder.mjs';
import {readCasePronunciationReference} from './case_pronunciation_reference.mjs';import {assertNativeEncoderReference} from './native_encoder_reference.mjs';
const invalid=()=>new Error('混语批量参考无效、不完整或不一致');
export function selectEligibleMixlingualCases(cases,prepare){
  if(!Array.isArray(cases)||cases.length!==2756||typeof prepare!=='function')throw invalid();
  const result=[],seen=new Set();
  for(let index=0;index<cases.length;index++){
    if(cases[index]?.status!==0)continue;const word=mixlingualProbeWord(index),key=word;
    if(seen.has(key))continue;
    try{prepare(word);}catch(error){if(error?.message==='混语单词编码器输入无效或未覆盖')continue;throw error;}
    seen.add(key);result.push({index,word});
  }
  return result;
}
export function assertMixlingualBatchIndices(expected,rows){
  if(!Array.isArray(expected)||!Array.isArray(rows)||rows.length!==expected.length)throw invalid();
  const index=new Map();for(const row of rows){
    if(!row||!Number.isInteger(row.index)||row.capture!==0||typeof row.reference!=='string'||!row.reference||index.has(row.index))throw invalid();
    index.set(row.index,row.reference);
  }
  if(expected.some((item)=>!index.has(item.index)))throw invalid();return index;
}
function main(){
  const standalone=process.argv.includes('--standalone'),args=process.argv.slice(2).filter((value)=>value!=='--standalone');
  if(!args[0]||!args[1])throw new Error('请提供混语探针目录及批量参考清单');
  const models=path.resolve(args[2]||path.join(path.dirname(fileURLToPath(import.meta.url)),'../tts-server/models/extracted'));
  const cases=readMixlingualProbe(path.resolve(args[0])),engine=loadNativeMixlingualEncoder(models),entry=standalone?null:loadNativeEnglishWordEncoder(models);
  const expected=selectEligibleMixlingualCases(cases,(word)=>engine.prepare(word)),rows=JSON.parse(fs.readFileSync(path.resolve(args[1]),'utf8'));
  const references=assertMixlingualBatchIndices(expected,rows);
  for(const item of expected){
    const directory=path.resolve(references.get(item.index)),request=JSON.parse(fs.readFileSync(path.join(directory,'request.json'),'utf8'));
    if(request.text!==item.word||request.voice!=='Microsoft Xiaoxiao'||request.speed!==0)throw invalid();
    const events=readCasePronunciationReference(directory).filter((event)=>event.call===11&&event.text===item.word);
    if(events.length!==1||events[0].status!==0||events[0].flags!==80||events[0].auxiliary!==2052)throw invalid();
    const actual=engine.prepare(item.word);if(JSON.stringify(actual.backendIds)!==JSON.stringify(events[0].phones)||entry&&JSON.stringify(actual)!==JSON.stringify(entry.prepare(item.word)))throw invalid();
    assertNativeEncoderReference(directory,actual);
  }
  console.log(JSON.stringify({probeCases:cases.length,eligible:expected.length,matched:expected.length,standalone,scope:'单、双字母大小写默认语速同次原链；整句和生产验收未覆盖'}));
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))try{main();}catch(error){console.error(error.message);process.exitCode=1;}
