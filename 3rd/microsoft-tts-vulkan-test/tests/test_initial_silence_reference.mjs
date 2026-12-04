import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {readInitialSilenceReference,readInitialQuoteLink} from '../initial_silence_reference.mjs';

test('首静音参考核验词身份、配置长度与完整结束状态',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'tts-initial-ref-'));
  try {
    const manifest=path.join(dir,'capture-complete.json'),file=path.join(dir,'initial-silence-1.txt');
    fs.writeFileSync(manifest,JSON.stringify({initialSilenceTrace:{calls:1,saved:1,failed:0}}));
    const data='status=0 mode=0 original7=350 original_start=100 aux=0 ready=0 pending=0 configs=8 start=100 before=1 after=2\nconfig 0 0 0 0 0 0 0 350\n0 0 0 1 2052 0 7532\n-1 3 1 1 2052 0 0020\n0 0 0 1 2052 0 7532\n';
    fs.writeFileSync(file,data);const item=readInitialSilenceReference(dir)[0];assert.equal(item.before[0].text,'甲');assert.equal(item.after[0].id,-1);
    const link=path.join(dir,'initial-quote-link.txt');fs.writeFileSync(link,'initial=1 quote=1 count=2\n');assert.equal(readInitialQuoteLink(dir),2);
    fs.writeFileSync(link,'initial=1 quote=1 count=0\n');assert.throws(()=>readInitialQuoteLink(dir));
    const zero=data.replace('mode=0','mode=2').replace('start=100 before=', 'start=0 before=');
    fs.writeFileSync(file,zero);assert.equal(readInitialSilenceReference(dir)[0].mode,2);
    fs.writeFileSync(file,zero.replace('original_start=100','original_start=0'));assert.throws(()=>readInitialSilenceReference(dir));
    for(const bad of [data.trimEnd(),data.replace('configs=8','configs=9'),data.replace('original7=350','original7=1'),data.replace('0 0 0 1 2052 0 7532\n','1 0 0 1 2052 0 7532\n'),data.replace('0020','0000')]){
      fs.writeFileSync(file,bad);assert.throws(()=>readInitialSilenceReference(dir));
    }
    fs.writeFileSync(file,data);fs.writeFileSync(manifest,JSON.stringify({initialSilenceTrace:{calls:1,saved:0,failed:1}}));
    assert.throws(()=>readInitialSilenceReference(dir));
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});
