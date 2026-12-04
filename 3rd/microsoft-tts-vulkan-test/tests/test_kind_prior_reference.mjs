import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {readKindPriorReference} from '../kind_prior_reference.mjs';
import {kindPriorCount,nativeKindPriorSample} from '../kind_prior_samples.mjs';
test('前词选择参考校验顺序、边界和完整结束状态',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'tts-kind-prior-'));
  try{
    const manifest=path.join(dir,'capture-complete.json'),file=path.join(dir,'kind-prior-probe.txt');
    fs.writeFileSync(manifest,JSON.stringify({kindPriorTrace:{calls:1,saved:1,failed:0}}));
    const data=`cases=${kindPriorCount}\n`+Array.from({length:kindPriorCount},(_,i)=>`${i} -1 -1\n`).join('');
    fs.writeFileSync(file,data);assert.equal(readKindPriorReference(dir).length,kindPriorCount);
    assert.equal(nativeKindPriorSample(0).current,0);assert.throws(()=>nativeKindPriorSample(kindPriorCount));
    for(const bad of [data.trimEnd(),data.replace('20 -1 -1\n','21 -1 -1\n'),data.replace('0 -1 -1\n','0 5 -1\n')]){fs.writeFileSync(file,bad);assert.throws(()=>readKindPriorReference(dir));}
    fs.writeFileSync(file,data);fs.writeFileSync(manifest,JSON.stringify({kindPriorTrace:{calls:1,saved:0,failed:1}}));assert.throws(()=>readKindPriorReference(dir));
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
