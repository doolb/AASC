import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {mapNativeInputCodeUnit,replaceNativeHanSpaces,prepareNativeInputText} from '../native_input_prepare.mjs';
import {readInputPrepareReference} from '../input_prepare_reference.mjs';
import {readInputRawReference} from '../input_raw_reference.mjs';
const options={additionalMappingsAbsent:true};

test('前置映射保留原字符表及汉字间首个空白的处理',()=>{
  assert.equal(prepareNativeInputText('ＡＢＣ１２３，甲　乙',options),'ABC123,甲,乙');
  assert.equal(replaceNativeHanSpaces('甲 \t 乙'),'甲,\t 乙');
  assert.equal(replaceNativeHanSpaces('\u9fa5 \u4e00'),'\u9fa5,\u4e00');
  assert.equal(replaceNativeHanSpaces('\u9fa6 \u4e00'),'\u9fa6 \u4e00');
  assert.equal(prepareNativeInputText('甲 😀 乙',options),'甲 😀 乙');
  assert.equal(mapNativeInputCodeUnit(0xff21,options),0x41);
  assert.equal(prepareNativeInputText('甲'.repeat(500),options).length,500);
  assert.throws(()=>prepareNativeInputText('甲'.repeat(501),options),/无效/u);
  assert.throws(()=>prepareNativeInputText('甲\0乙',options),/无效/u);
  assert.throws(()=>prepareNativeInputText('甲'),/未覆盖/u);
});

test('原前置探针拒绝码元表截断、行错位及结束计数失败',()=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'tts-input-prepare-test-'));
  try {
    const manifest=path.join(directory,'capture-complete.json'),mapFile=path.join(directory,'input-prepare-map.bin');
    const input=path.join(directory,'input-prepare-input.txt'),output=path.join(directory,'input-prepare-reference.txt');
    fs.writeFileSync(manifest,JSON.stringify({inputPrepareTrace:{calls:1,saved:1,failed:0}}));
    const map=Buffer.alloc(4+65535*4);map.writeUInt32LE(65535);fs.writeFileSync(mapFile,map);
    fs.writeFileSync(input,'7532\n');fs.writeFileSync(output,'case=0 status=1 text=7532\n');
    assert.equal(readInputPrepareReference(directory).samples.length,1);
    fs.writeFileSync(output,'case=1 status=1 text=7532\n');assert.throws(()=>readInputPrepareReference(directory),/无效/u);
    fs.writeFileSync(output,'case=0 status=1 text=7532\n');fs.writeFileSync(mapFile,map.subarray(0,-1));
    assert.throws(()=>readInputPrepareReference(directory),/无效/u);
  }finally{fs.rmSync(directory,{recursive:true,force:true});}
});

test('原始XML文本追踪校验长度、尾部和结束计数',()=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'tts-input-raw-test-'));
  try{
    const manifest=path.join(directory,'capture-complete.json'),file=path.join(directory,'input-raw-1.txt');
    fs.writeFileSync(manifest,JSON.stringify({inputRawTrace:{calls:1,saved:1,failed:0}}));
    fs.writeFileSync(file,'length=2 text=75324e59\n');assert.deepEqual(readInputRawReference(directory),['甲乙']);
    for(const bad of ['length=3 text=75324e59\n','length=2 text=75324e59','length=1 text=0000\n']){
      fs.writeFileSync(file,bad);assert.throws(()=>readInputRawReference(directory),/无效/u);
    }
    fs.writeFileSync(file,'length=2 text=75324e59\n');fs.writeFileSync(manifest,JSON.stringify({inputRawTrace:{calls:1,saved:0,failed:1}}));
    assert.throws(()=>readInputRawReference(directory),/无效/u);
  }finally{fs.rmSync(directory,{recursive:true,force:true});}
});
