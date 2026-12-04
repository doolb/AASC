import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readQuoteChainReference } from '../quote_chain_reference.mjs';
test('引号参考要求范围、词数和结束计数完整',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'tts-quote-ref-'));
  try{
    fs.writeFileSync(path.join(dir,'capture-complete.json'),JSON.stringify({quoteChainTrace:{calls:1,saved:1,failed:0}}));
    const file=path.join(dir,'quote-chain-1.txt'),word='0 1 2 2 0 0 0 0 000300020004\n';
    const content=`config=10000 status=0 count=3 groups=1\n${word.repeat(6)}0 2\n`;
    fs.writeFileSync(file,content);assert.deepEqual(readQuoteChainReference(dir)[0].groups,[{start:0,end:2}]);
    fs.writeFileSync(file,content.replace('0 2\n','2 2\n'));assert.throws(()=>readQuoteChainReference(dir));
    fs.writeFileSync(file,content.slice(0,-1));assert.throws(()=>readQuoteChainReference(dir));
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
