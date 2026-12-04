import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readSilenceActionReference } from '../silence_action_reference.mjs';
test('静音动作追踪必须包含完整事件和结束计数',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'tts-silence-action-'));
  try {
    fs.writeFileSync(path.join(dir,'capture-complete.json'),JSON.stringify({silenceActionTrace:{calls:1,saved:1,failed:0}}));
    const file=path.join(dir,'silence-action-1.txt');
    const value='mode=natural status=0 count=1\n0 0 0 0 0 0 0 2 100 200 0 0 0 0 0 0 0 0 1 0 0 100\n';
    fs.writeFileSync(file,value);assert.equal(readSilenceActionReference(dir)[0].events.length,1);
    fs.writeFileSync(file,value.replace('mode=natural','mode=unknown'));assert.throws(()=>readSilenceActionReference(dir));
    fs.writeFileSync(file,value.replace('mode=natural','mode=special'));assert.equal(readSilenceActionReference(dir)[0].mode,'special');
    fs.writeFileSync(file,value.slice(0,-1));assert.throws(()=>readSilenceActionReference(dir));
    fs.writeFileSync(file,value.replace(' 2 100 200 ',' 3 100 200 '));assert.throws(()=>readSilenceActionReference(dir));
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});
