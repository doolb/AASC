import {test} from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {readSentenceSpecialModelReference} from '../sentence_special_model_reference.mjs';
test('实际词表参考仅接受完整摘要、索引和结束状态',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'tts-special-model-'));
  try{
    const manifest=path.join(dir,'capture-complete.json'),file=path.join(dir,'sentence-special-model-reference.txt');
    fs.writeFileSync(manifest,JSON.stringify({sentenceBreakTrace:{calls:1,saved:1,failed:0}}));
    const data=`entries=2 alternatives=1 hash1=0000000000000001 hash2=0000000000000002 cases=10\n${Array.from({length:10},(_,i)=>`${Math.floor(i/5)} ${i%5} ${i}`).join('\n')}\n`;
    fs.writeFileSync(file,data);assert.equal(readSentenceSpecialModelReference(dir).results.length,10);
    for(const bad of [data.trimEnd(),data.replace('cases=10','cases=9'),data.replace('0 1 1','0 2 1'),data.replace('1 4 9','1 4 513')]){fs.writeFileSync(file,bad);assert.throws(()=>readSentenceSpecialModelReference(dir));}
    fs.writeFileSync(file,data);fs.writeFileSync(manifest,JSON.stringify({sentenceBreakTrace:{calls:1,saved:0,failed:1}}));assert.throws(()=>readSentenceSpecialModelReference(dir));
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
