import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readReferencePhones, readReferenceCapture, comparePhones, comparePhoneChunks } from '../reference_compare.mjs';

test('参考读取包含全部编码器分句，并排除解码器张量', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tts-reference-test-'));
  try {
    for (const [run, name, values] of [[1, 'inputs', [2, 68, 1]], [2, 'inputs', [2, 17, 1]], [3, 'mel', [5]]]) {
      const stem = path.join(directory, `s001-r00${run}-i00`);
      fs.writeFileSync(`${stem}.json`, JSON.stringify({ name, type: 6, shape: [1, values.length], bytes: values.length * 4 }));
      const bytes = Buffer.alloc(values.length * 4);
      values.forEach((value, index) => bytes.writeInt32LE(value, index * 4));
      fs.writeFileSync(`${stem}.bin`, bytes);
    }
    assert.deepEqual(readReferencePhones(directory), [[2, 68, 1], [2, 17, 1]]);
    fs.writeFileSync(path.join(directory, 's001-r002-i00.bin'), Buffer.alloc(4));
    assert.throws(() => readReferencePhones(directory), /长度无效/u);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('参考缺失中间运行或触及代理上限时拒绝假定完整', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tts-reference-limit-test-'));
  const write = (run) => {
    const stem = path.join(directory, `s001-r${String(run).padStart(3, '0')}-i00`);
    fs.writeFileSync(`${stem}.json`, JSON.stringify({ name: 'inputs', type: 6, shape: [1, 1], bytes: 4 }));
    fs.writeFileSync(`${stem}.bin`, Buffer.alloc(4));
  };
  try {
    write(1); write(3);
    assert.throws(() => readReferencePhones(directory), /序号不连续/u);
    write(2);
    for (let run = 4; run <= 10; run += 1) write(run);
    assert.throws(() => readReferencePhones(directory), /采集上限/u);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('参考存在多个编码器会话时不能用文件名猜测调用顺序', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tts-reference-sessions-test-'));
  try {
    for (const session of [1, 2]) {
      const stem = path.join(directory, `s00${session}-r001-i00`);
      fs.writeFileSync(`${stem}.json`, JSON.stringify({ name: 'inputs', type: 6, shape: [1, 1], bytes: 4 }));
      fs.writeFileSync(`${stem}.bin`, Buffer.alloc(4));
    }
    assert.throws(() => readReferencePhones(directory), /多个编码器会话/u);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('结束清单核验实际次数、保存错误和尾段缺失，旧参考仅允许非严格读取', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tts-reference-complete-test-'));
  try {
    const stem = path.join(directory, 's001-r001-i00');
    fs.writeFileSync(`${stem}.json`, JSON.stringify({ name: 'inputs', type: 6, shape: [1, 1], bytes: 4 }));
    fs.writeFileSync(`${stem}.bin`, Buffer.alloc(4));
    assert.equal(readReferenceCapture(directory).referenceComplete, false);
    assert.throws(() => readReferenceCapture(directory, { requireComplete: true }), /缺少完整性/u);
    const file = path.join(directory, 'capture-complete.json');
    const write = (entry, unknown = 0) => fs.writeFileSync(file, JSON.stringify({ version: 1, unknown, sessions: [entry] }));
    const valid = { session: 1, runs: 1, saved: 1, failed: 0 };
    write(valid);
    assert.equal(readReferenceCapture(directory, { requireComplete: true }).referenceComplete, true);
    for (const entry of [{ ...valid, runs: 2, saved: 2 }, { ...valid, saved: 0, failed: 1 },
      { ...valid, session: 2 }, { ...valid, runs: 10, saved: 10 }]) {
      write(entry);
      assert.throws(() => readReferenceCapture(directory), /结束清单/u);
    }
    write(valid, 1);
    assert.throws(() => readReferenceCapture(directory), /结束清单/u);
    fs.writeFileSync(file, '{');
    assert.throws(() => readReferenceCapture(directory));
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('参考差分对插入、删除、替换分别对齐，不能因末句遗漏而通过', () => {
  assert.equal(comparePhones([2, 68, 1], [2, 68, 1]).exact, true);
  const names = new Map([[1, '~'], [2, '-bos-'], [3, '-'], [25, 'br1']]);
  const result = comparePhones([2, 3, 1], [2, 25, 1], names);
  assert.equal(result.distance, 1);
  assert.deepEqual(result.categories, { boundary: 1, tone: 0, phone: 0 });
  assert.deepEqual(result.edits.map(({ actual, reference }) => [actual, reference]), [['-', 'br1']]);
  assert.equal(comparePhones([2, 1], [2, 1, 2, 1]).distance, 2);
  assert.equal(comparePhones([2, 1, 2, 1], [2, 1]).distance, 2);
  assert.equal(comparePhones([], [2]).distance, 1);
});

test('拼平音素相同但分句位置不同不能通过', () => {
  const actual = [[2, 3], [4, 1]];
  assert.equal(comparePhoneChunks(actual, [[2, 3], [4, 1]]).exact, true);
  const result = comparePhoneChunks(actual, [[2], [3, 4, 1]]);
  assert.equal(result.distance, 0);
  assert.equal(result.chunksExact, false);
  assert.equal(result.exact, false);
});

test('长请求上限必须由同次清单显式声明，并按数值次序读取全部后段',()=>{
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'tts-reference-long-'));
 try{
  for(let run=1;run<=12;run++){
   const stem=path.join(directory,`s1-r${run}-i00`),bytes=Buffer.alloc(4);bytes.writeInt32LE(run);
   fs.writeFileSync(stem+'.json',JSON.stringify({name:'inputs',type:6,shape:[1,1],bytes:4}));fs.writeFileSync(stem+'.bin',bytes);
  }
  const file=path.join(directory,'capture-complete.json'),manifest={version:1,encoderLimit:20,unknown:0,sessions:[{session:1,runs:12,saved:12,failed:0}]};
  fs.writeFileSync(file,JSON.stringify(manifest));assert.deepEqual(readReferenceCapture(directory,{requireComplete:true}).chunks,Array.from({length:12},(_,i)=>[i+1]));
  for(const encoderLimit of [10,12,9,1026,'20']){
   fs.writeFileSync(file,JSON.stringify({...manifest,encoderLimit}));assert.throws(()=>readReferenceCapture(directory,{requireComplete:true}),/采集上限/u);
  }
  fs.writeFileSync(file,JSON.stringify({...manifest,sessions:[{session:1,runs:13,saved:13,failed:0}]}));assert.throws(()=>readReferenceCapture(directory,{requireComplete:true}),/结束清单/u);
 }finally{fs.rmSync(directory,{recursive:true,force:true});}
});
