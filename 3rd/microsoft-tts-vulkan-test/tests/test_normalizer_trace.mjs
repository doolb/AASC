import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readNormalizerTraceLines } from '../normalizer_trace.mjs';

test('规范化结束握手拒绝缺失调用、写入失败及截断尾行', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tts-normalizer-trace-test-'));
  try {
    const manifest = path.join(directory, 'capture-complete.json'), trace = path.join(directory, 'normalizer-trace.txt');
    const write = (value) => fs.writeFileSync(manifest, JSON.stringify({ normalizerTrace: value }));
    write({ calls: 2, saved: 2, failed: 0 });
    fs.writeFileSync(trace, 'first\nsecond\n');
    assert.deepEqual(readNormalizerTraceLines(directory), ['first', 'second']);
    fs.writeFileSync(trace, 'first\r\nsecond\r\n');
    assert.deepEqual(readNormalizerTraceLines(directory), ['first', 'second']);
    fs.writeFileSync(trace, 'first\nsecond');
    assert.throws(() => readNormalizerTraceLines(directory), /末尾/u);
    fs.writeFileSync(trace, 'first\n');
    assert.throws(() => readNormalizerTraceLines(directory), /数量/u);
    for (const value of [{ calls: 2, saved: 1, failed: 1 }, { calls: 2, saved: 1, failed: 0 },
      { calls: 0, saved: 0, failed: 0 }, { calls: 1025, saved: 1025, failed: 0 }]) {
      write(value);
      assert.throws(() => readNormalizerTraceLines(directory), /清单/u);
    }
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('显式允许零次调用时仍拒绝多余记录及失败计数', () => {
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'tts-empty-normalizer-test-'));
  try {
    const manifest=path.join(directory,'capture-complete.json'),file=path.join(directory,'normalizer-trace.txt');
    fs.writeFileSync(manifest,JSON.stringify({normalizerTrace:{calls:0,saved:0,failed:0}}));
    assert.deepEqual(readNormalizerTraceLines(directory,{allowEmpty:true}),[]);
    assert.throws(()=>readNormalizerTraceLines(directory),/清单/u);
    fs.writeFileSync(file,'unexpected\n');assert.throws(()=>readNormalizerTraceLines(directory,{allowEmpty:true}),/多余/u);
  } finally {fs.rmSync(directory,{recursive:true,force:true});}
});
