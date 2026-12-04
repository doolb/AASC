import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {kindFollowingCount,nativeKindFollowingSample,readKindFollowingReference} from '../kind_following_reference.mjs';
test('句段后续词参考要求完整、有序和合法索引',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'tts-kind-following-'));
  try{
    const manifest=path.join(dir,'capture-complete.json'),file=path.join(dir,'kind-following-probe.txt');
    fs.writeFileSync(manifest,JSON.stringify({kindPriorTrace:{calls:1,saved:1,failed:0}}));
    const data=`cases=${kindFollowingCount}\n${Array.from({length:kindFollowingCount},(_,i)=>`${i} -1`).join('\n')}\n`;
    fs.writeFileSync(file,data);assert.equal(readKindFollowingReference(dir).length,kindFollowingCount);
    for(const bad of [data.trimEnd(),data.replace('cases=116640','cases=1'),data.replace('1 -1\n','2 -1\n'),data.replace('2 -1\n','2 5\n')]){fs.writeFileSync(file,bad);assert.throws(()=>readKindFollowingReference(dir));}
    assert.throws(()=>nativeKindFollowingSample(kindFollowingCount));
    fs.writeFileSync(file,data);fs.writeFileSync(manifest,JSON.stringify({kindPriorTrace:{calls:1,saved:0,failed:1}}));assert.throws(()=>readKindFollowingReference(dir));
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
