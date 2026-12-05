/** 同次核验已独立分解的原片段、词典单候选发音和最终组合。 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readReferenceCapture } from './reference_compare.mjs';
import { readCasePronunciationReference } from './case_pronunciation_reference.mjs';
import { loadNativeCompoundPronouncer } from './native_compound_pronouncer.mjs';
try {
  if(!process.argv[2])throw new Error('请提供同次片段组合参考');readReferenceCapture(process.argv[2],{requireComplete:true});
  const events=readCasePronunciationReference(process.argv[2]),native=loadNativeCompoundPronouncer(path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../tts-server/models/extracted'));
  if(!native)throw new Error('缺少独立组合资源');let calls=0,fragments=0,pending=[];
  for(const event of events) {
    if(event.call===7&&event.caller===0x21ac41)pending.push(event);
    if(event.call!==15)continue;
    if(event.lex!==0x1cfcd0||event.auxiliary!==0xdf6f0||event.caller!==0x21c4d3||event.flags!==384)throw new Error('原组合方法或容量未覆盖');
    const actual=native.prepare(event.text);
    if(actual.status!==event.status||JSON.stringify(actual.phones)!==JSON.stringify(event.phones))throw new Error('独立组合状态或音素与原版不一致');
    if(actual.status===0) {
      if(actual.fragments.map(item=>item.word).join(' ')!==event.scope||actual.fragments.length!==pending.length)throw new Error('独立组合片段与原版不一致');
      for(let index=0;index<pending.length;index++)if(pending[index].status!==0||pending[index].text!==actual.fragments[index].word||String.fromCharCode(...pending[index].phones)!==actual.fragments[index].phones)throw new Error('独立片段发音与原版不一致');
      fragments+=actual.fragments.length;
    }
    pending=[];calls++;
  }
  if(!calls||pending.length)throw new Error('没有完整的原片段组合调用');
  console.log(JSON.stringify({calls,fragments,matched:true,scope:'受限单候选片段及组合；通用发音和全文未覆盖'}));
}catch(error){console.error(error.message);process.exitCode=1;}
