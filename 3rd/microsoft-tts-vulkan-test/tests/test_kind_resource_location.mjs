import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
const find=createRequire(import.meta.url)('../kind_resource_location.cjs');
const root='14989f09ab92984ea8b382867d871cc5',dir='bc04f7e548f6d14186f2b0fe5c0fbfff';
const type='9e35a2005fc08241aacc31bef50d04ef',instance='73504d4d80af404b941702da510d2bdc';
function fixture(){
  const b=Buffer.alloc(124),header=(offset,t,i,n)=>{Buffer.from(t,'hex').copy(b,offset);Buffer.from(i,'hex').copy(b,offset+16);b.writeBigUInt64LE(BigInt(n),offset+32);};
  header(0,root,'0'.repeat(32),84);header(40,dir,'0'.repeat(32),44);header(80,type,instance,4);b.writeUInt32LE(123,120);return b;
}
test('只定位容器内目标资源并拒绝截断或错误类型',()=>{
  const d=fs.mkdtempSync(path.join(os.tmpdir(),'tts-kind-location-'));
  try{
    const f=path.join(d,'model.dat'),b=fixture();fs.writeFileSync(f,b);assert.deepEqual(find(f),{offset:120,size:4});
    fs.writeFileSync(f,b.subarray(0,123));assert.throws(()=>find(f));
    const bad=Buffer.from(b);bad[80]^=1;fs.writeFileSync(f,bad);assert.throws(()=>find(f));
  }finally{fs.rmSync(d,{recursive:true,force:true});}
});
