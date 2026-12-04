import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {readKindBoundaryReference} from '../kind_boundary_reference.mjs';
import {kindBoundaryCount} from '../kind_boundary_samples.mjs';
test('原来源边界参考校验顺序、截断和完成状态',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'tts-kind-boundary-'));
  try{
    const manifest=path.join(dir,'capture-complete.json'),file=path.join(dir,'kind-boundary-probe.txt');
    fs.writeFileSync(manifest,JSON.stringify({kindBoundaryTrace:{calls:1,saved:1,failed:0}}));
    const data=`cases=${kindBoundaryCount}\n`+Array.from({length:kindBoundaryCount},(_,i)=>`${i} 0\n`).join('');
    fs.writeFileSync(file,data);assert.equal(readKindBoundaryReference(dir).length,kindBoundaryCount);
    for(const bad of [data.trimEnd(),data.replace('20 0\n','21 0\n'),data.replace(`cases=${kindBoundaryCount}`,'cases=1')]){fs.writeFileSync(file,bad);assert.throws(()=>readKindBoundaryReference(dir));}
    fs.writeFileSync(file,data);fs.writeFileSync(manifest,JSON.stringify({kindBoundaryTrace:{calls:1,saved:0,failed:1}}));assert.throws(()=>readKindBoundaryReference(dir));
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
