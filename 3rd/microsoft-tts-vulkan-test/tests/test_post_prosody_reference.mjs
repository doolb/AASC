import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {readPostProsodyReference} from '../post_prosody_reference.mjs';

test('韵律入口允许标点前缀后单个空格哨兵并验证计数和截断',()=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'tts-post-prosody-test-'));
  try{
    const manifest=path.join(directory,'capture-complete.json'),file=path.join(directory,'post-prosody-1.txt');
    fs.writeFileSync(manifest,JSON.stringify({postProsodyTrace:{calls:1,saved:1,failed:0}}));
    const good='count=3\nkind=3 text=0020\nkind=0 text=7532\nkind=1 text=3002\n';
    fs.writeFileSync(file,good);assert.deepEqual(readPostProsodyReference(directory),[['甲','。']]);
    const leading='count=4\nkind=1 text=0022\nkind=3 text=0020\nkind=0 text=7532\nkind=1 text=3002\n';
    fs.writeFileSync(file,leading);assert.deepEqual(readPostProsodyReference(directory),[['"','甲','。']]);
    const punctuation='count=2\nkind=1 text=003f\nkind=1 text=0021\n';
    fs.writeFileSync(file,punctuation);assert.deepEqual(readPostProsodyReference(directory),[['?','!']]);
    fs.writeFileSync(file,punctuation.replace('kind=1 text=003f','kind=0 text=003f'));assert.throws(()=>readPostProsodyReference(directory));
    fs.writeFileSync(file,leading.replace('kind=1 text=0022','kind=0 text=0022'));assert.throws(()=>readPostProsodyReference(directory));
    for(const bad of [good.trimEnd(),good.replace('count=3','count=4'),good.replace('kind=3 text=0020','kind=3 text=7532'),
      good.replace('kind=0 text=7532','kind=2 text=7532'),good.replace('kind=0 text=7532','kind=3 text=0020')]) {
      fs.writeFileSync(file,bad);assert.throws(()=>readPostProsodyReference(directory),/无效/u);
    }
    fs.writeFileSync(file,good);fs.writeFileSync(manifest,JSON.stringify({postProsodyTrace:{calls:1,saved:0,failed:1}}));
    assert.throws(()=>readPostProsodyReference(directory),/无效/u);
  }finally{fs.rmSync(directory,{recursive:true,force:true});}
});
