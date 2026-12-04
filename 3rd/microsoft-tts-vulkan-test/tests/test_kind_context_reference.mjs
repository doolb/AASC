import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {readKindContextReference} from '../kind_context_reference.mjs';
test('类别上下文参考验证词序、属性完整性和结束状态',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'tts-kind-context-'));
  try{
    const manifest=path.join(dir,'capture-complete.json'),file=path.join(dir,'kind-context-1.txt');
    fs.writeFileSync(manifest,JSON.stringify({kindContextTrace:{calls:1,saved:1,failed:0}}));
    const attrs=Array.from({length:21},(_,i)=>`attr ${i} 0 1 +`).join('\n');
    const data=`current=0 count=2 model_size=120 default_tag=90\nword 0 8 2052 90 0 1 -1 1 0 0 0 - 7532\nword 0 8 2052 90 2 1 -1 1 0 0 0 - 4e59\n${attrs}\nresult 1 0 8\nafter 0 0 8\nafter 1 0 8\n`;
    fs.writeFileSync(file,data);assert.equal(readKindContextReference(dir)[0].words[1].text,'乙');
    for(const bad of [data.trimEnd(),data.replace('count=2','count=3'),data.replace('attr 12 ','attr 13 '),data.replace('7532','0000'),data.replace('after 0 0 8','after 0 1 8'),data.replace('after 1 0 8','after 0 0 8')]){
      fs.writeFileSync(file,bad);assert.throws(()=>readKindContextReference(dir));
    }
    fs.writeFileSync(file,data);fs.writeFileSync(manifest,JSON.stringify({kindContextTrace:{calls:1,saved:0,failed:1}}));assert.throws(()=>readKindContextReference(dir));
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
