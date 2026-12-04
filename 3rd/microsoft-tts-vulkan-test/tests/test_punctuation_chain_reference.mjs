import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readPunctuationChainReference } from '../punctuation_chain_reference.mjs';
test('标点参考要求追踪计数和首尾记录完整',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'tts-punct-ref-'));
  try {
    const completion=path.join(dir,'capture-complete.json'), trace=path.join(dir,'punctuation-chain-1.txt');
    fs.writeFileSync(completion,JSON.stringify({punctuationChainTrace:{calls:1,saved:1,failed:0}}));
    const sample='table=0 sentence=0 end=0 status=0 before=1 after=1\n0 -1 0 0 0 0 0 1 2 0 0 0\n0 -1 0 0 0 0 0 1 2 0 0 0\n';
    fs.writeFileSync(trace,sample);assert.equal(readPunctuationChainReference(dir).length,1);
    fs.writeFileSync(trace,sample.slice(0,-1));assert.throws(()=>readPunctuationChainReference(dir));
    fs.writeFileSync(trace,sample);fs.writeFileSync(completion,JSON.stringify({punctuationChainTrace:{calls:1,saved:0,failed:1}}));
    assert.throws(()=>readPunctuationChainReference(dir));
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});
