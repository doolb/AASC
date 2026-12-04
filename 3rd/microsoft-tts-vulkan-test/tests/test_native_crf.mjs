import test from 'node:test';
import assert from 'node:assert/strict';
import { parseNativeCrfModel, parseNativeCrfModels } from '../native_crf.mjs';

// 人工两词Trie及权重，不包含原模型、词库或捕获数据。
function fixture() {
  const trie = Buffer.alloc(62);
  trie.writeUInt16LE(1); trie.writeUInt16LE(1, 12); trie.writeUInt32LE(2, 20);
  trie.writeUInt32LE(2, 28); trie.writeUInt32LE(60, 40); trie.writeUInt16LE(256, 48);
  trie.writeUInt32LE(0x10061, 52); trie.writeUInt32LE(0x30062, 56); trie[61] = 1;
  const strings = Buffer.from('A\0B\0U0:Word.Text\0', 'utf16le');
  const trieStart = 80, unaryStart = trieStart + trie.length, binaryStart = unaryStart + 8, stringStart = binaryStart + 16;
  const bytes = Buffer.alloc(stringStart + strings.length);
  Buffer.from('54440000430d5c0d7bbdd7409a9c266b31969fdd', 'hex').copy(bytes);
  bytes.writeUInt32LE(bytes.length - 20, 20); bytes.writeUInt16LE(0x804, 24); bytes.write('CRF\0', 28); bytes.writeUInt32LE(100, 32);
  [stringStart, strings.length, 2, 1, trie.length, 8, 16].forEach((value, index) => bytes.writeUInt32LE(value, 36 + index * 4));
  bytes.writeFloatLE(2, 64); [0, 4, 8].forEach((value, index) => bytes.writeUInt32LE(value, 68 + index * 4));
  trie.copy(bytes, trieStart); [0.5, -0.5, 1, 2, 3, 4].forEach((value, index) => bytes.writeFloatLE(value, unaryStart + index * 4));
  strings.copy(bytes, stringStart); return bytes;
}

test('CRF保留资源标签、模板、特征序号和原连续权重区评分', () => {
  const bytes = fixture(), model = parseNativeCrfModel(bytes);
  assert.deepEqual(model.labels, ['A', 'B']); assert.deepEqual(model.templates, ['U0:Word.Text']);
  assert.equal(model.featureAt(0), 'a'); assert.equal(model.featureAt(1), 'b');
  assert.equal(model.scoreUnigram([0, -1, 1], 0), 3);
  assert.equal(model.scoreUnigram([0, 1], 1), 3);
  assert.equal(model.scoreBigram([0, -1, 0], 1, 0), 12);
  bytes.fill(0); assert.equal(model.scoreUnigram([0], 0), 1);
  for (const ids of [[-2], [0.1], [2], Array(4097).fill(0)]) assert.throws(() => model.scoreUnigram(ids, 0), /无效/u);
  assert.throws(() => model.scoreBigram([4], 0, 0), /无效/u);
  assert.throws(() => model.scoreUnigram([0], 2), /无效/u);
});

test('CRF目录按声明大小隔离模型，并拒绝坏引用与非有限权重', () => {
  const model = fixture(), name = Buffer.from('甲\0', 'utf16le'), bytes = Buffer.alloc(20 + model.length + name.length + 4);
  bytes.writeUInt32LE(20 + model.length + 4); bytes.writeUInt32LE(20, 4); bytes.writeUInt32LE(1, 8);
  model.copy(bytes, 20); bytes.fill(0x7f, 20 + model.length, 24 + model.length); name.copy(bytes, 24 + model.length);
  const models = parseNativeCrfModels(bytes); assert.equal(models.get('甲').directoryTrailingBytes, 4);
  assert.equal(models.get('甲').scoreUnigram([0], 0), 1);
  for (const at of [20, 36, 40, 44, 48, 52, 56, 60, 68]) {
    const bad = fixture(); bad.writeUInt32LE(0xffffffff, at); assert.throws(() => parseNativeCrfModel(bad), /无效/u);
  }
  const bad = fixture(); bad.writeFloatLE(NaN, 142); assert.throws(() => parseNativeCrfModel(bad), /无效/u);
  for (const input of [null, Buffer.alloc(0), Buffer.alloc(68)]) assert.throws(() => parseNativeCrfModel(input), /无效/u);
  bytes.writeUInt32LE(bytes.length + 1); assert.throws(() => parseNativeCrfModels(bytes), /无效/u);
});
