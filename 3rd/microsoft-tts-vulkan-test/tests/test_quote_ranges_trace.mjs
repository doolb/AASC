import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readQuoteRangesTrace } from '../quote_ranges_trace.mjs';
test('真实范围追踪必须完整包含词、表与结果',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'tts-ranges-ref-'));
  try{
    fs.writeFileSync(path.join(dir,'capture-complete.json'),JSON.stringify({quoteRangesInputTrace:{calls:1,saved:1,failed:0}}));
    const file=path.join(dir,'quote-ranges-trace-1.txt');
    const content='enabled=1 status=0 words=2 patterns=1 groups=1\n34 34 0\n1 0022\n1 0022\n0 1\n';
    fs.writeFileSync(file,content);assert.deepEqual(readQuoteRangesTrace(dir)[0].groups,[{start:0,end:1}]);
    fs.writeFileSync(file,content.slice(0,-1));assert.throws(()=>readQuoteRangesTrace(dir));
    fs.writeFileSync(file,content.replace('0 1\n','1 1\n'));assert.throws(()=>readQuoteRangesTrace(dir));
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
