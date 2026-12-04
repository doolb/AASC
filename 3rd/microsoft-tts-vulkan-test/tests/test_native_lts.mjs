import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadNativeLts, parseNativeLts } from '../native_lts.mjs';

// 人工资源使用自造标签；测试中不包含微软词典、模型或采集数据。
function integers(values, width = 4) {
  const bytes = Buffer.alloc(values.length * width);
  values.forEach((value, index) => width === 4 ? bytes.writeUInt32LE(value, index * width) : bytes.writeUInt16LE(value, index * width));
  return bytes;
}
function block(parts) {
  const body = Buffer.concat(parts), size = Math.ceil((body.length + 4) / 4) * 4;
  return Buffer.concat([integers([size]), body, Buffer.alloc(size - 4 - body.length)]);
}
function strings(values) {
  let offset = 0;
  const data = values.map((value) => Buffer.from(value + '\0', 'utf16le'));
  const offsets = data.map((bytes) => { const start = offset; offset += bytes.length / 2; return start; });
  return block([integers([values.length, ...offsets, offset * 2]), ...data]);
}
function fixture({ distribution = false, alternatives = 2, member = true, operation = 3, brokenQuestion = false } = {}) {
  const nodes = distribution ? [0, 1024] : [1, 0, 0, 2, 0, 3];
  const weights = distribution ? integers(Array.from({ length: alternatives }, (_, index) =>
    [((index + 2) << 6) | (index ? 0 : alternatives), 1]).flat(), 2) : Buffer.alloc(0);
  const questions = distribution ? Buffer.alloc(0) : integers([
    brokenQuestion ? 0 : (operation << 13) | (operation < 5 ? 1 << 10 : 0), 5 << 13
  ], 2);
  return Buffer.concat([
    strings(['@', 'a']), strings(['@', '', ...Array.from({ length: alternatives }, (_, index) => `xx${index + 1}`)]),
    integers([1, 1, member ? 2 : 0, 1, 1, 0]),
    block([integers([1]), integers([0], 2)]),
    block([integers([nodes.length / 2]), integers(nodes, 2), integers([weights.length]), weights,
      integers([questions.length]), questions])
  ]);
}

test('原 LTS 人工资源按条件位集合与相对树节点生成输出', () => {
  assert.equal(parseNativeLts(fixture()).pronounce('A'), 'xx1');
  assert.equal(parseNativeLts(fixture({ operation: 6 })).pronounce('a'), 'xx2');
  assert.equal(parseNativeLts(fixture({ operation: 6, member: false })).pronounce('a'), 'xx1');
  assert.equal(parseNativeLts(fixture()).pronounce('aaaa'), 'xx1 xx1 xx1 xx1');
});

test('原 LTS 概率候选用原 CRT 短排序选择同分项，输入不静默截断', () => {
  const model = parseNativeLts(fixture({ distribution: true }));
  assert.equal(model.pronounce('a'), 'xx2');
  assert.equal(parseNativeLts(fixture({ distribution: true, alternatives: 10 })).pronounce('a'), 'xx1');
  for (const value of ['', 'a'.repeat(128), 'café', 'a1', 'b', 'a😀', null]) {
    assert.throws(() => model.pronounce(value), /英文|映射/u);
  }
});

test('原 LTS 拒绝截断、越界计数及循环问题，缺失语言包不创建资源', () => {
  const bytes = fixture();
  for (const length of [0, 4, 20, bytes.length - 1]) assert.throws(() => parseNativeLts(bytes.subarray(0, length)), /格式无效/u);
  for (const [offset, value] of [[0, 0xffffffff], [4, 1000000], [8, 1000000]]) {
    const broken = Buffer.from(bytes); broken.writeUInt32LE(value, offset);
    assert.throws(() => parseNativeLts(broken), /格式无效/u);
  }
  assert.throws(() => parseNativeLts(fixture({ brokenQuestion: true })), /格式无效/u);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tts-lts-missing-'));
  try { assert.equal(loadNativeLts(directory), null); }
  finally { fs.rmSync(directory, { recursive: true, force: true }); }
});
