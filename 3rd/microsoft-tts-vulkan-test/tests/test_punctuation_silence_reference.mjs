import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readPunctuationSilenceReference } from '../punctuation_silence_reference.mjs';
test('跨阶段参考校验所有计数及词对象索引',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'tts-cross-ref-'));
  try{
    const write=(name,text)=>fs.writeFileSync(path.join(dir,name),text);
    const ok={calls:1,saved:1,failed:0};
    write('capture-complete.json',JSON.stringify({quoteRangesInputTrace:ok,punctuationChainTrace:ok,quoteChainTrace:ok,sentenceEndTrace:ok,boundaryChainTrace:ok,silenceActionTrace:ok,silenceFullTrace:ok}));
    write('quote-ranges-trace-1.txt','enabled=1 status=0 words=1 patterns=1 groups=0\n34 34 0\n0 7532\n');
    const p='0 -1 0 0 0 0 0 1 2 0 0 0\n';write('punctuation-chain-1.txt',`table=0 sentence=0 end=0 status=0 before=1 after=1\n${p}${p}`);
    const q='0 1 1 2 0 0 0 0 0003\n';write('quote-chain-1.txt',`config=10000 status=0 count=1 groups=0\n${q}${q}`);
    const e='0 0 1 2 0 0 0 0\n';write('sentence-end-1.txt',`mode=0 status=0 count=1\n${e}${e}`);
    const b='0 1 0 0 0 0\n';write('boundary-chain-1.txt',`language=2052 status=0 count=1\n${b}${b}`);
    write('silence-action-1.txt','mode=natural status=0 count=0\n');write('silence-full-map-1.txt','final=1 count=0\nconfig 0 2 100 200 0 250\n');
    write('silence-full-1.txt','status=0 before=1 after=1 first=1 last=1\n0 -1 0 2 0 0 0 0 1 2052 0 0 0 0 0 1 0 0 0 0 7532\n0 -1 0 2 0 0 0 0 1 2052 0 7532\n');
    write('punct-silence-map-1.txt','origin=1 punct=1 quote=1 end=1 boundary=1 count=1\n0\n');
    assert.equal(readPunctuationSilenceReference(dir).length,1);
    write('punct-silence-map-1.txt','origin=1 punct=1 quote=1 end=1 boundary=1 count=1\n1\n');assert.throws(()=>readPunctuationSilenceReference(dir));
    write('punct-silence-map-1.txt','origin=1 punct=1 quote=1 end=1 boundary=2 count=1\n0\n');assert.throws(()=>readPunctuationSilenceReference(dir));
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
