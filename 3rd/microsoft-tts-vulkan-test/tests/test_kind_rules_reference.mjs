import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {readKindRulesReference} from '../kind_rules_reference.mjs';
test('规则参考校验模式、顺序、返回值和完成状态',()=>{
  const d=fs.mkdtempSync(path.join(os.tmpdir(),'tts-kind-rules-'));
  try{
    const m=path.join(d,'capture-complete.json'),f=path.join(d,'kind-rules-probe.txt');fs.writeFileSync(m,JSON.stringify({kindRulesTrace:{calls:1,saved:1,failed:0}}));
    const data='mode=0 size=120 keys=1 cases=4\n0 0 -1 1 0\n0 1 0 0 5\n0 2 1 0 8\n0 3 -1 1 0\n';fs.writeFileSync(f,data);assert.equal(readKindRulesReference(d).results.length,4);
    for(const bad of [data.trimEnd(),data.replace('mode=0','mode=2'),data.replace('0 2 1 0 8','0 3 1 0 8'),data.replace('0 0 -1 1 0','0 0 -1 0 0')]){fs.writeFileSync(f,bad);assert.throws(()=>readKindRulesReference(d));}
    fs.writeFileSync(f,data);fs.writeFileSync(m,JSON.stringify({kindRulesTrace:{calls:1,saved:0,failed:1}}));assert.throws(()=>readKindRulesReference(d));
  }finally{fs.rmSync(d,{recursive:true,force:true});}
});
