import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {readKindWritebackReference,nativeKindWritebackSample} from '../kind_writeback_reference.mjs';
test('人工分类写回参考校验结束标志、数量和编号',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'tts-kind-writeback-'));
  try{
    const manifest=path.join(dir,'capture-complete.json'),file=path.join(dir,'kind-writeback-probe.txt');
    fs.writeFileSync(manifest,JSON.stringify({kindRulesTrace:{calls:1,saved:1,failed:0}}));
    const data=`mode=0 size=120 keys=1 cases=96\n${Array.from({length:96},(_,i)=>`${i} 0 1 2 7`).join('\n')}\n`;
    fs.writeFileSync(file,data);assert.equal(readKindWritebackReference(dir).results.length,96);
    for(const bad of [data.trimEnd(),data.replace('cases=96','cases=95'),data.replace('1 0 1 2 7\n','2 0 1 2 7\n'),data.replace('2 0 1 2 7\n','2 0 3 2 7\n')]){fs.writeFileSync(file,bad);assert.throws(()=>readKindWritebackReference(dir));}
    const table={count:1,keyAt:()=> '甲'};assert.equal(nativeKindWritebackSample(95,table).words[0].kind,4);assert.throws(()=>nativeKindWritebackSample(96,table));
    fs.writeFileSync(file,data);fs.writeFileSync(manifest,JSON.stringify({kindRulesTrace:{calls:1,saved:0,failed:1}}));assert.throws(()=>readKindWritebackReference(dir));
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
