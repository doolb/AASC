import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadNativeSyllables, parseNativeSyllables } from '../native_syllables.mjs';

// 人工音素属性与辅音组合，不包含原词典或采集输出。
function fixture() {
  const entries = [['&', 0x40000000], ['-', 0x40000000], ['AA', 1], ['EH', 1], ['P', 0], ['R', 0], ['T', 0], ['1', 0x10000000], ['2', 0x20000000], ['N',6], ['B',2]];
  const definitions = Buffer.alloc(8 + entries.length * 52);
  definitions.writeUInt32LE(52); definitions.writeUInt32LE(entries.length, 4);
  entries.forEach(([name, flags], index) => {
    const start = 8 + index * 52;
    definitions.writeUInt16LE(index + 1, start); definitions.write(name, start + 2, 40, 'utf16le');
    definitions.writeUInt32LE(flags, start + 48);
  });
  const patterns = [[6], [5, 6], [7, 6], [7]], bytes = Buffer.alloc(4 + patterns.length * 8);
  bytes.writeUInt32LE(patterns.length);
  patterns.forEach((values, row) => values.forEach((value, column) => bytes.writeUInt16LE(value, 4 + row * 8 + column * 2)));
  return { bytes, definitions };
}

test('原音节化保留重音并从右向左使用资源辅音组合', () => {
  const { bytes, definitions } = fixture(), model = parseNativeSyllables(bytes, definitions);
  assert.deepEqual(model.syllabify(['AA1', 'P', 'R', 'EH2']), ['AA', '1', '-', 'P', 'R', 'EH', '2']);
  assert.deepEqual(model.encodeIds(['AA1','P','R','EH2']),[3,8,5,6,4,9]);
  assert.deepEqual(model.completeIds([3,6,2,4]),[3,6,2,4]);
  assert.deepEqual(model.splitIds([3,6,2,4]),[3,2,6,4]);
  assert.deepEqual(model.completeIds([3,8,5,6,4,9]),[3,8,2,5,6,4,9]);
  for(const codes of [[2,3],[3,2],[3,2,2,4]]){assert.equal(model.isComplete(codes),false);assert.deepEqual(model.completeIds(codes),model.splitIds(codes));}
  // 某组缺少音节时原版整串重切，其他组的旧边界也会重新定位。
  assert.deepEqual(model.completeIds([3,3,6,2,4]),[3,2,3,2,6,4]);
  assert.equal(model.isComplete([3,6,2,4]),true);
  assert.equal(model.isComplete([10]),false);assert.equal(model.isComplete([10,11]),true);
  assert.deepEqual(model.splitIds([3, 5, 7, 4]), [3, 5, '-', 7, 4].map((value) => value === '-' ? 2 : value));
  assert.deepEqual(model.syllabify(['AA', '-', 'EH']), ['AA', '-', 'EH']);
  assert.deepEqual(model.syllabify(['P', 'R', 'EH']), ['P', 'R', 'EH']);
  assert.deepEqual(model.syllabify(['AA', 'P', 'R', 'EH', 'T', 'R', 'AA']), ['AA', '-', 'P', 'R', 'EH', '-', 'T', 'R', 'AA']);
});

test('原音节化明确拒绝未知音素和无界输入', () => {
  const { bytes, definitions } = fixture(), model = parseNativeSyllables(bytes, definitions);
  for (const value of [[], [0], [65535], [3.5], new Array(1537).fill(3)]) assert.throws(() => model.splitIds(value), /无效/u);
  for (const value of [['UNKNOWN'], ['P1'], [null], []]) assert.throws(() => model.syllabify(value), /音节化/u);
});

test('原音节化拒绝截断、无效编号和空辅音记录，缺资源明确返回空', () => {
  const { bytes, definitions } = fixture();
  assert.throws(() => parseNativeSyllables(bytes.subarray(0, bytes.length - 1), definitions), /格式无效/u);
  for (const values of [[4, 0], [4, 65535], [8, 5]]) {
    const bad = Buffer.from(bytes); bad.writeUInt16LE(values[1], values[0]);
    if (values[0] === 4 && values[1] === 0) bad.writeUInt16LE(0, 6);
    assert.throws(() => parseNativeSyllables(bad, definitions), /格式无效/u);
  }
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tts-syllables-'));
  try { assert.equal(loadNativeSyllables(directory), null); }
  finally { fs.rmSync(directory, { recursive: true, force: true }); }
});
