import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readReferencePhones, comparePhones } from '../reference_compare.mjs';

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
