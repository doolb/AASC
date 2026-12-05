import {test} from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {assertNativeEncoderReference} from '../native_encoder_reference.mjs';
test('声学参考的速度张量必须属于同一编码器会话与运行',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'tts-encoder-ref-')),write=(name,data)=>fs.writeFileSync(path.join(dir,name),data);
  try{
    write('capture-complete.json',JSON.stringify({version:1,unknown:0,sessions:[{session:1,runs:1,saved:1,failed:0}],quoteChainTrace:{calls:1,saved:1,failed:0}}));
    write('quote-chain-1.txt','config=0 status=0 count=1 groups=0\n0 1 1 0 0 0 0 0 0001\n0 1 1 0 0 0 0 0 0001\n');
    write('s001-r001-i00.json',JSON.stringify({name:'inputs',type:6,shape:[1,1],bytes:4}));const ids=Buffer.alloc(4);ids.writeInt32LE(1);write('s001-r001-i00.bin',ids);
    write('s001-r001-i01.json',JSON.stringify({name:'speed_ratios',type:1,shape:[1,1],bytes:4}));const speed=Buffer.alloc(4);speed.writeFloatLE(1);write('s001-r001-i01.bin',speed);
    const native={ids:[1],speedRatios:[1],backendIds:[1]};assert.doesNotThrow(()=>assertNativeEncoderReference(dir,native));
    fs.renameSync(path.join(dir,'s001-r001-i01.json'),path.join(dir,'s002-r001-i01.json'));fs.renameSync(path.join(dir,'s001-r001-i01.bin'),path.join(dir,'s002-r001-i01.bin'));
    assert.throws(()=>assertNativeEncoderReference(dir,native));
  }finally{for(const name of fs.readdirSync(dir))fs.unlinkSync(path.join(dir,name));fs.rmdirSync(dir);}
});
