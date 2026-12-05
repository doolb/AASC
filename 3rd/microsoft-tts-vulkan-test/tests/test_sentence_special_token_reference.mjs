import {test} from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {readSentenceSpecialTokenReference} from '../sentence_special_token_reference.mjs';
test('特殊词元参考校验完整状态、顺序及数值边界',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'tts-special-token-'));
  const manifest=path.join(dir,'capture-complete.json'),file=path.join(dir,'sentence-special-token-reference.txt');
  try{
    fs.writeFileSync(manifest,JSON.stringify({sentenceBreakTrace:{calls:1,saved:1,failed:0}}));
    const data='cases=5\n0 0 0 3 0 2 65 0 2\n0 1 0 18 0 2 0 0 2\n0 2 -1\n0 3 0 3 0 1 1 0 1\n0 4 0 3 0 1 1 0 1\n';
    fs.writeFileSync(file,data);assert.deepEqual(readSentenceSpecialTokenReference(dir,1)[0],{status:0,type:3,start:0,length:2,attribute:65,flags:0,end:2});
    for(const bad of [data.trimEnd(),data.replace('cases=5','cases=4'),data.replace('0 1 0','0 2 0'),data.replace('0 2 -1','0 2 -2'),data.replace('65 0 2','65 0 513')]){fs.writeFileSync(file,bad);assert.throws(()=>readSentenceSpecialTokenReference(dir,1));}
    fs.writeFileSync(file,data);fs.writeFileSync(manifest,JSON.stringify({sentenceBreakTrace:{calls:1,saved:0,failed:1}}));assert.throws(()=>readSentenceSpecialTokenReference(dir,1));
  }finally{fs.unlinkSync(file);fs.unlinkSync(manifest);fs.rmdirSync(dir);}
});
