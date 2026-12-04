import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readSilenceFullReference } from '../silence_full_reference.mjs';
test('静音词链要求事件、源词映射和两组结束计数完整',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'tts-full-ref-'));
  try {
    fs.writeFileSync(path.join(dir,'capture-complete.json'),JSON.stringify({silenceFullTrace:{calls:1,saved:1,failed:0},silenceActionTrace:{calls:1,saved:1,failed:0}}));
    fs.writeFileSync(path.join(dir,'silence-action-1.txt'),'mode=natural status=0 count=1\n0 0 1 0 0 0 0 2 100 200 250 0 0 0 0 0 0 1 0 250 0 250\n');
    const file=path.join(dir,'silence-full-1.txt');
    const content='status=0 before=1 after=2 first=1 last=1\n0 -1 0 4 1 0 0 0 1 2052 0 0 0 0 0 1 0 0 0 0 7532\n0 -1 0 4 1 0 1 0 1 2052 0 7532\n-1 0 3 4 1 250 0 1 1 2052 0 0020\n';
    fs.writeFileSync(file,content);assert.throws(()=>readSilenceFullReference(dir));
    fs.writeFileSync(path.join(dir,'silence-full-map-1.txt'),'final=1 count=1\nconfig 0 2 100 200 0 250\n0\n');
    assert.equal(readSilenceFullReference(dir)[0].events[0].source,0);
    fs.writeFileSync(file,content.slice(0,-1));assert.throws(()=>readSilenceFullReference(dir));
    fs.writeFileSync(file,content);fs.writeFileSync(path.join(dir,'silence-full-map-2.txt'),'final=1 count=0\n');
    assert.throws(()=>readSilenceFullReference(dir));
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});
