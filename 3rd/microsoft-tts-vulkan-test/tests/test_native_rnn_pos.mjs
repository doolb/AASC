import test from 'node:test';
import assert from 'node:assert/strict';
import { parseNativeVocabTrie } from '../native_vocab_trie.mjs';
import { nativeRnnExp, parseNativeRnnPos, predictNativeRnnPos } from '../native_rnn_pos.mjs';

// 人工双终结节点，不包含正式词库、模型或捕获结果。
function trieFixture() {
  const bytes = Buffer.alloc(62);
  bytes.writeUInt16LE(1); bytes.writeUInt16LE(1, 12);
  bytes.writeUInt32LE(2, 20); bytes.writeUInt32LE(2, 28); bytes.writeUInt32LE(60, 40);
  bytes.writeUInt16LE(256, 48);
  bytes.writeUInt32LE(0x10061, 52); bytes.writeUInt32LE(0x30062, 56);
  bytes[60] = 0; bytes[61] = 1;
  return bytes;
}

test('压缩词序保留终结节点排名，并拒绝越界码与截断', () => {
  const bytes = trieFixture(), trie = parseNativeVocabTrie(bytes);
  assert.equal(trie.count, 2); assert.equal(trie.wordAt(0), 'a'); assert.equal(trie.wordAt(1), 'b');
  bytes.fill(0); assert.equal(trie.wordAt(1), 'b');
  for (const rank of [-1, 2, 0.5]) assert.throws(() => trie.wordAt(rank), /无效/u);
  const broken = trieFixture(); broken[60] = 2;
  assert.throws(() => parseNativeVocabTrie(broken).wordAt(0), /无效/u);
  assert.throws(() => parseNativeVocabTrie(trieFixture().subarray(0, 60)), /无效/u);
});

function toy(offset = 0) {
  const matrix = (rows, columns, values) => ({ rows, columns, stride: columns, values: Float32Array.from(values) });
  return { vocabulary: new Map([['<s>', 0], ['</s>', 1], ['<unk>', 2], ['good', 3], ['bad', 4]]),
    vocabularyCount: 5, hiddenSize: 2, labels: ['positive', 'negative'], features: { WORD: [offset] },
    matrices: [matrix(2, 5, [0, 0, 0, 8, -8, 0, 0, 0, -8, 8]), matrix(2, 2, [0, 0, 0, 0]), null, null, matrix(2, 2, [1, 0, 0, 1])] };
}

test('浮点RNN区分当前词与未来上下文，每次请求重置状态', () => {
  const model = toy(), context = toy(1);
  assert.deepEqual(predictNativeRnnPos(model, ['good', 'bad']), ['positive', 'negative']);
  assert.deepEqual(predictNativeRnnPos(context, ['absent', 'good']), ['positive', 'positive']);
  assert.deepEqual(predictNativeRnnPos(context, ['absent', 'bad']), ['negative', 'positive']);
  assert.deepEqual(predictNativeRnnPos(model, ['good']), ['positive']);
  assert.deepEqual(predictNativeRnnPos(model, []), []);
  for (const words of [null, [''], ['\0'], ['x'.repeat(513)], Array(4097).fill('x')]) {
    assert.throws(() => predictNativeRnnPos(model, words), /输入无效/u);
  }
});

test('原指数近似保持边界，并拒绝无模型结构的资源', () => {
  assert.notEqual(nativeRnnExp(0), Math.exp(0));
  assert.equal(nativeRnnExp(-1000), nativeRnnExp(-700));
  assert.equal(nativeRnnExp(1000), nativeRnnExp(700));
  assert.ok(nativeRnnExp(-10) < nativeRnnExp(0) && nativeRnnExp(0) < nativeRnnExp(10));
  for (const bytes of [null, Buffer.alloc(0), Buffer.alloc(127), Buffer.alloc(128)]) {
    assert.throws(() => parseNativeRnnPos(bytes), /无效/u);
  }
});
