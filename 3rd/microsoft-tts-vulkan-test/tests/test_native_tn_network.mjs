import test from 'node:test';
import assert from 'node:assert/strict';
import { parseNativeTnNetwork, loadNativeTnNetwork } from '../native_tn_network.mjs';

// 人工网络只含哨兵、虚构字符串和索引，未使用任何私有资源或原输出。
function fixture() {
  const header = Buffer.alloc(60);
  header.write('7890338c86fbeb4084de7fb7add37406', 0, 'hex');
  header.writeUInt32LE(1, 16); header.writeUInt32LE(1, 20);
  header.writeUInt16LE(1, 24);
  const record = Buffer.alloc(64); record.writeUInt32LE(42);
  const frame = (bytes) => {
    const prefix = Buffer.alloc(8); prefix.writeUInt32LE(1); prefix.writeUInt32LE(bytes.length, 4);
    return Buffer.concat([prefix, bytes]);
  };
  const strings = Buffer.from('\0OverallToplevel\0imaginary\0', 'utf16le');
  const lists = Buffer.alloc(28);
  lists.writeUInt32LE(1, 8); lists.writeUInt32LE(17, 12);
  lists.writeUInt32LE(2, 16); lists.writeUInt32LE(3, 20); lists.writeUInt32LE(5, 24);
  return Buffer.concat([header, record, frame(strings), frame(strings), frame(lists), Buffer.alloc(4)]);
}

test('TN 原资源布局保留定长表、UTF16 偏移及零项8字节语义', () => {
  const bytes = fixture(), network = parseNativeTnNetwork(bytes);
  assert.deepEqual(network.counts, [1, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal(network.record(0, 0).readUInt32LE(), 42);
  assert.equal(network.stringAt(0, 0), '');
  assert.equal(network.stringAt(0, 1), 'OverallToplevel');
  assert.equal(network.stringAt(1, 17), 'imaginary');
  assert.deepEqual(network.listAt(0), []);
  assert.deepEqual(network.listAt(8), [17]);
  assert.deepEqual(network.listAt(16), [3, 5]);
  bytes.fill(0); network.record(0, 0).fill(0); network.tableBytes(0).fill(0); network.poolBytes(0).fill(0);
  assert.equal(network.record(0, 0).readUInt32LE(), 42);
  assert.equal(network.stringAt(0, 1), 'OverallToplevel');
});

test('TN 每个截断位置和多余尾字节均明确拒绝', () => {
  const bytes = fixture();
  for (let size = 0; size < bytes.length; size += 1) assert.throws(() => parseNativeTnNetwork(bytes.subarray(0, size)), /格式无效/u);
  assert.throws(() => parseNativeTnNetwork(Buffer.concat([bytes, Buffer.alloc(1)])), /格式无效/u);
});

test('TN 拒绝未知版本、越界计数、坏字符串池和坏变长池', () => {
  const bytes = fixture(), stringsLength = Buffer.byteLength('\0OverallToplevel\0imaginary\0', 'utf16le');
  const listStart = 124 + 2 * (8 + stringsLength) + 8;
  const mutations = [
    (b) => b.writeUInt32LE(2, 16), (b) => b.writeUInt16LE(1, 26),
    (b) => b.writeUInt32LE(0xffffffff, 28), (b) => b.writeUInt32LE(2, 124),
    (b) => b.writeUInt32LE(stringsLength - 1, 128), (b) => b.writeUInt16LE(65, 134),
    (b) => b.writeUInt16LE(65, 132 + stringsLength - 2),
    (b) => b.writeUInt32LE(1, listStart), (b) => b.writeUInt32LE(0xffffffff, listStart + 8),
    (b) => b.writeUInt32LE(1, b.length - 4)
  ];
  for (const mutate of mutations) { const bad = Buffer.from(bytes); mutate(bad); assert.throws(() => parseNativeTnNetwork(bad), /格式无效/u); }
});

test('TN 查询不接受记录内部偏移、非法表号或非整数', () => {
  const network = parseNativeTnNetwork(fixture());
  for (const value of [-1, 8, 0.5, NaN]) assert.throws(() => network.tableBytes(value), /格式无效/u);
  for (const value of [-1, 1, 0.5]) assert.throws(() => network.record(0, value), /格式无效/u);
  for (const value of [-1, 2, 1000, 1.5]) assert.throws(() => network.stringAt(0, value), /格式无效/u);
  for (const value of [-1, 4, 12, 28, 0.5]) assert.throws(() => network.listAt(value), /格式无效/u);
  assert.throws(() => network.stringAt(2, 0), /格式无效/u);
  assert.throws(() => network.poolBytes(3), /格式无效/u);
  assert.throws(() => loadNativeTnNetwork('.', 'unknown'), /格式无效/u);
});

test('TN 原规则预筛区分UTF16字符、末尾位置和结构化输入', () => {
  const bytes = fixture(); bytes.writeUInt32LE(17, 60 + 0x34);
  const network = parseNativeTnNetwork(bytes);
  assert.equal(network.canStart(0, 'i'), true);
  assert.equal(network.canStart(0, 'z'), false);
  assert.equal(network.canStart(0, 'zi', 1), true);
  assert.equal(network.canStart(0, 'i', 1), false);
  assert.equal(network.canStart(0, '', 0, true), true);
  assert.equal(network.canStart(0, '\ud83d'), false);
  for (const field of [0x38, 0x3c]) {
    const flagged = Buffer.from(bytes); flagged.writeUInt32LE(1, 60 + field);
    assert.equal(parseNativeTnNetwork(flagged).canStart(0, ''), true);
  }
  for (const args of [[1, 'a'], [0, 'a\0'], [0, 'a', -1], [0, 'a', 2], [0, 'a', 0, 1], [0, 'a'.repeat(1025)]]) {
    assert.throws(() => network.canStart(...args), /格式无效/u);
  }
});
