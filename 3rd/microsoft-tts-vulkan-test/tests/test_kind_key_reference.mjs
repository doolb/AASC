import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {readKindKeyReference} from '../kind_key_reference.mjs';
test('原一级键参考要求样本、索引和结束计数一致',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'tts-kind-ref-'));
  try{
    const manifest=path.join(dir,'capture-complete.json'),file=path.join(dir,'kind-key-probe.txt');
    fs.writeFileSync(manifest,JSON.stringify({kindKeyTrace:{calls:1,saved:1,failed:0}}));
    const data='mode=0 size=96 keys=2 cases=8\n0 0 0\n1 1 -1\n2 1 -1\n3 0 1\n4 1 -1\n5 1 -1\n6 1 -1\n7 1 -1\n';
    fs.writeFileSync(file,data);assert.equal(readKindKeyReference(dir).results.length,8);
    for(const bad of [data.trimEnd(),data.replace('cases=8','cases=7'),data.replace('mode=0','mode=2'),data.replace('1 1 -1','1 0 -1'),data.replace('3 0 1','4 0 1')]){fs.writeFileSync(file,bad);assert.throws(()=>readKindKeyReference(dir));}
    fs.writeFileSync(file,data);fs.writeFileSync(manifest,JSON.stringify({kindKeyTrace:{calls:1,saved:0,failed:1}}));assert.throws(()=>readKindKeyReference(dir));
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
