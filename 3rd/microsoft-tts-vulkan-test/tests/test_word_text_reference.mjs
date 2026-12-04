import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {readWordTextReference,wordTextReferenceCount,wordTextReferenceInput} from '../word_text_reference.mjs';

test('原普通词人工参考校验顺序、完整结束计数及输出编码',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'tts-word-text-'));
  try {
    const completion=path.join(dir,'capture-complete.json'),file=path.join(dir,'word-text-probe.txt');
    fs.writeFileSync(completion,JSON.stringify({wordTextTrace:{calls:1,saved:1,failed:0}}));
    const content=Array.from({length:wordTextReferenceCount},(_,index)=>`${index} 0 0061\n`).join('');
    fs.writeFileSync(file,content);
    assert.equal(readWordTextReference(dir).length,wordTextReferenceCount);
    assert.equal(wordTextReferenceInput(0).charCodeAt(0),1);
    assert.equal(wordTextReferenceInput(65535),'A\u0300');
    assert.throws(()=>wordTextReferenceInput(wordTextReferenceCount));
    fs.writeFileSync(file,content.replace('20 0 0061\n','21 0 0061\n'));
    assert.throws(()=>readWordTextReference(dir));
    fs.writeFileSync(file,content.slice(0,-1));assert.throws(()=>readWordTextReference(dir));
    fs.writeFileSync(completion,JSON.stringify({wordTextTrace:{calls:1,saved:0,failed:1}}));
    assert.throws(()=>readWordTextReference(dir));
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});
