import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadNativeWordBreaker, nativeCharacterClass, nativeWordsFromLabels, parseNativeWordBreaker } from '../native_wordbreaker.mjs';

/** 完全人工的零权重网络；用输出偏置强制四分类，不包含任何微软模型权重。 */
function fixture() {
  const network = 24, table = 64, bidirectional = 88, childBytes = 132976;
  const forward = bidirectional + 32, backward = forward + childBytes, linear = backward + childBytes, end = linear + 2096;
  const embedding = end + 8, bytes = Buffer.alloc(embedding + 20947 * 64 * 4);
  const u16 = (offset, value) => bytes.writeUInt16LE(value, offset), u32 = (offset, value) => bytes.writeUInt32LE(value, offset);
  u32(0, network); u32(4, end - network); u32(8, embedding); u32(12, 20947); u32(16, 64);
  bytes.set(Buffer.from('3a9b05bf4a74a44982143e46368344b5', 'hex'), network);
  u32(network + 16, 3); u32(network + 24, table - network);
  u32(table, 2); u32(table + 4, bidirectional - table); u32(table + 8, linear - table);
  u16(bidirectional, 64); u16(bidirectional + 2, 128); u16(bidirectional + 4, 0x103);
  u32(bidirectional + 8, linear - bidirectional); u32(bidirectional + 12, 20);
  u32(bidirectional + 16, forward - bidirectional); u32(bidirectional + 20, backward - bidirectional);
  for (const start of [forward, backward]) {
    u16(start, 64); u16(start + 2, 64); u16(start + 4, 0x100); u16(start + 10, 64);
    u16(start + 14, 1); u16(start + 76, 512); u32(start + 100, childBytes);
    for (const [field, offset] of [[56, 112], [64, 1136], [88, 132464], [92, 132208], [96, 132720]]) u32(start + field, offset);
  }
  u16(linear, 128); u16(linear + 2, 4); u16(linear + 4, 1); u16(linear + 6, 1); u16(linear + 8, 512);
  u16(linear + 10, 20); u16(linear + 12, 4); u32(linear + 16, 2096);
  bytes.writeFloatLE(1, linear + 32 + 3 * 4);
  return { bytes, forward, linear, embedding };
}

test('原字符分类区分汉字、原数字集合、拉丁字母及标点', () => {
  assert.deepEqual([...'中9①㊿９Aéｚ% 。'].map((char) => nativeCharacterClass(char.charCodeAt(0))), [1, 2, 2, 5, 2, 3, 3, 3, 4, 4, 4]);
  assert.equal(nativeCharacterClass(0x9fcc), 1);
  assert.equal(nativeCharacterClass(0x9fcd), 5);
  for (const code of [-1, 65536, 3.5, null]) assert.throws(() => nativeCharacterClass(code), /字符无效/u);
});

test('原词界后处理保留缩合、连字符、小数百分比及前导标点语义', () => {
  const mixed = "中文 hello-world don't 12.5%";
  assert.deepEqual(nativeWordsFromLabels(mixed, new Array(mixed.length).fill(3)), ['中', '文', 'hello-world', "don't", '12.5%']);
  assert.deepEqual(nativeWordsFromLabels('! .7 -AB', [3, 0, 2, 0, 0, 0, 0, 2]), ['!', '.7', '-AB']);
  assert.throws(() => nativeWordsFromLabels('中文', [0]), /边界输入无效/u);
});

test('人工浮点网络通过正式布局读取，跨批长输入保持字数且每次独立', () => {
  const { bytes } = fixture(), model = parseNativeWordBreaker(bytes);
  assert.deepEqual(model.predict('中'), [3]);
  assert.deepEqual(model.segment('中文'), ['中', '文']);
  assert.deepEqual(model.predict('中'.repeat(41)), new Array(41).fill(3));
  for (const value of ['', '\0', '中'.repeat(1025), null]) assert.throws(() => model.predict(value), /文本无效/u);
});

test('原分词加载拒绝越界、非浮点布局和非有限权重，缺资源不猜测', () => {
  const { bytes, forward, embedding } = fixture();
  for (const length of [0, 128, bytes.length - 1]) assert.throws(() => parseNativeWordBreaker(bytes.subarray(0, length)), /格式无效/u);
  for (const [offset, value] of [[0, 0xffffffff], [12, 65537], [16, 128], [forward + 64, 0xffffffff], [embedding, 0x7fc00000]]) {
    const bad = Buffer.from(bytes); bad.writeUInt32LE(value, offset);
    assert.throws(() => parseNativeWordBreaker(bad), /格式无效/u);
  }
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tts-wordbreaker-'));
  try { assert.equal(loadNativeWordBreaker(directory), null); }
  finally { fs.rmSync(directory, { recursive: true, force: true }); }
});
