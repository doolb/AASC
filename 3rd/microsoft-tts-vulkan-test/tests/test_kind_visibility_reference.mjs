import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {readKindVisibilityReference,nativeKindVisibilitySample} from '../kind_visibility_reference.mjs';
test('辅助标志参考要求全部样本、有序且采集完成',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'tts-kind-visibility-'));
  try{
    const manifest=path.join(dir,'capture-complete.json'),file=path.join(dir,'kind-visibility-probe.txt');
    fs.writeFileSync(manifest,JSON.stringify({kindPriorTrace:{calls:1,saved:1,failed:0}}));
    const data=`cases=90\n${Array.from({length:90},(_,i)=>`${i} 1`).join('\n')}\n`;
    fs.writeFileSync(file,data);assert.equal(readKindVisibilityReference(dir).length,90);
    for(const bad of [data.trimEnd(),data.replace('cases=90','cases=89'),data.replace('1 1\n','2 1\n'),data.replace('2 1\n','2 3\n')]){fs.writeFileSync(file,bad);assert.throws(()=>readKindVisibilityReference(dir));}
    fs.writeFileSync(file,data);fs.writeFileSync(manifest,JSON.stringify({kindPriorTrace:{calls:1,saved:0,failed:1}}));assert.throws(()=>readKindVisibilityReference(dir));
    assert.deepEqual(nativeKindVisibilitySample(14),{kind:0,normalSkip:0,sourceSpanNodes:4,pronNonempty:1});
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
