import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {readSentenceBreakReference} from '../sentence_break_reference.mjs';
import {buildSentenceBreakSamples,encodeSentenceBreakSamples} from '../sentence_break_samples.mjs';
test('句子切分参考必须包含一致输入、完整结果和结束标志',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'tts-sentence-break-'));
  try{
    const samples=buildSentenceBreakSamples(),manifest=path.join(dir,'capture-complete.json'),input=path.join(dir,'sentence-break-input.txt'),output=path.join(dir,'sentence-break-reference.txt');
    fs.writeFileSync(manifest,JSON.stringify({sentenceBreakTrace:{calls:1,saved:1,failed:0}}));fs.writeFileSync(input,encodeSentenceBreakSamples(samples));
    const data=`cases=${samples.length}\n${samples.map((_,i)=>`${i} 1 0 0 0 0 0`).join('\n')}\n`;
    fs.writeFileSync(output,data);assert.equal(readSentenceBreakReference(dir).length,samples.length);
    for(const bad of [data.trimEnd(),data.replace(`cases=${samples.length}`,'cases=1'),data.replace('1 1 0 0 0 0 0','2 1 0 0 0 0 0'),data.replace('2 1 0 0 0 0 0','2 1 0 2 0 0 0')]){fs.writeFileSync(output,bad);assert.throws(()=>readSentenceBreakReference(dir));}
    fs.writeFileSync(output,data);fs.writeFileSync(input,encodeSentenceBreakSamples(samples).replace('7532','7533'));assert.throws(()=>readSentenceBreakReference(dir));
    fs.writeFileSync(input,encodeSentenceBreakSamples(samples));fs.writeFileSync(manifest,JSON.stringify({sentenceBreakTrace:{calls:1,saved:0,failed:1}}));assert.throws(()=>readSentenceBreakReference(dir));
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
