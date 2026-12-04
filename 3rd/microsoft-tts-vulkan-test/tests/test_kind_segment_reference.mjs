import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {readKindSegmentReference} from '../kind_segment_reference.mjs';
import {kindSegmentCount,nativeKindSegmentSample} from '../kind_segment_samples.mjs';
test('句段参考校验完整计数、索引顺序和结束状态',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'tts-kind-segment-'));
  try{
    const manifest=path.join(dir,'capture-complete.json'),file=path.join(dir,'kind-segment-probe.txt');
    fs.writeFileSync(manifest,JSON.stringify({kindSegmentTrace:{calls:1,saved:1,failed:0}}));
    const data=`cases=${kindSegmentCount}\n`+Array.from({length:kindSegmentCount},(_,i)=>`${i} -1\n`).join('');
    fs.writeFileSync(file,data);assert.equal(readKindSegmentReference(dir).length,kindSegmentCount);
    assert.equal(nativeKindSegmentSample(0).current,0);assert.throws(()=>nativeKindSegmentSample(kindSegmentCount));
    for(const bad of [data.trimEnd(),data.replace('20 -1\n','21 -1\n'),data.replace('0 -1\n','0 -2\n')]){fs.writeFileSync(file,bad);assert.throws(()=>readKindSegmentReference(dir));}
    fs.writeFileSync(file,data);fs.writeFileSync(manifest,JSON.stringify({kindSegmentTrace:{calls:1,saved:0,failed:1}}));assert.throws(()=>readKindSegmentReference(dir));
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
