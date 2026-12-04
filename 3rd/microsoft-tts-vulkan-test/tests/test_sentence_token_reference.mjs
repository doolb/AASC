import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {buildSentenceBreakSamples,encodeSentenceBreakSamples} from '../sentence_break_samples.mjs';
import {readSentenceTokenReference} from '../sentence_token_reference.mjs';
test('词元参考必须包含每个样本的有序事件、有效跨度及结束计数',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'tts-sentence-token-'));
  try{
    const samples=buildSentenceBreakSamples(),manifest=path.join(dir,'capture-complete.json'),input=path.join(dir,'sentence-break-input.txt'),file=path.join(dir,'sentence-token-reference.txt');
    fs.writeFileSync(manifest,JSON.stringify({sentenceBreakTrace:{calls:1,saved:1,failed:0}}));fs.writeFileSync(input,encodeSentenceBreakSamples(samples));
    const data=`cases=${samples.length}\n${samples.map((text,i)=>`sample ${i}\ntoken ${i} 0 0 ${text.length} 0 0 0 17 0 0 0 0 0\nend ${i} 1`).join('\n')}\n`;
    fs.writeFileSync(file,data);assert.equal(readSentenceTokenReference(dir).length,samples.length);
    for(const bad of [data.trimEnd(),data.replace('sample 1\n','sample 2\n'),data.replace('end 1 1','end 1 2'),data.replace('token 1 0 0 1 0','token 1 0 0 1 2')]){fs.writeFileSync(file,bad);assert.throws(()=>readSentenceTokenReference(dir));}
    fs.writeFileSync(file,data);fs.writeFileSync(input,encodeSentenceBreakSamples(samples).replace('7532','7533'));assert.throws(()=>readSentenceTokenReference(dir));
    fs.writeFileSync(input,encodeSentenceBreakSamples(samples));fs.writeFileSync(manifest,JSON.stringify({sentenceBreakTrace:{calls:1,saved:0,failed:1}}));assert.throws(()=>readSentenceTokenReference(dir));
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
