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
  assert.deepEqual([...trie.words()], [{ index: 0, word: 'a' }, { index: 1, word: 'b' }]);
  assert.throws(() => [...trie.words(1)], /无效/u);
  assert.throws(() => [...trie.words(0)], /无效/u);
  const wrongCount = trieFixture(); wrongCount.writeUInt32LE(3, 20);
  assert.throws(() => [...parseNativeVocabTrie(wrongCount).words()], /无效/u);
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

test('中文辅助特征按当前词映射及未知词回退，保留特征位置偏移', () => {
  const model = toy();
  model.features.AUXO = [0]; model.auxiliarySize = 2;
  model.auxiliary = [new Map([['good', 0], ['<unk>', 1]])];
  model.matrices[0] = { rows: 2, columns: 7, stride: 7,
    values: Float32Array.from([0, 0, 0, 0, 0, 8, -8, 0, 0, 0, 0, 0, -8, 8]) };
  assert.deepEqual(predictNativeRnnPos(model, ['good', 'missing']), ['positive', 'negative']);
  model.features.AUXO = [1];
  assert.deepEqual(predictNativeRnnPos(model, ['missing', 'good']), ['positive', 'negative']);
});

test('中文多音字资源拒绝越界模型起点、候选表及非法阈值', async () => {
  const { parseNativePolyphonyRnn } = await import('../native_polyphony_rnn.mjs');
  const bytes = Buffer.alloc(256); bytes.writeUInt32LE(32); bytes.writeUInt32LE(1, 4);
  bytes.writeFloatLE(0.7, 8); bytes.writeUInt16LE(0x884c, 16);
  for (const input of [null, Buffer.alloc(0), Buffer.alloc(31), bytes]) assert.throws(() => parseNativePolyphonyRnn(input), /无效/u);
  for (const threshold of [0, -1, 2, NaN, Infinity]) {
    bytes.writeFloatLE(threshold, 8); assert.throws(() => parseNativePolyphonyRnn(bytes), /无效/u);
  }
  bytes.writeFloatLE(0.7, 8); bytes.writeUInt32LE(255); assert.throws(() => parseNativePolyphonyRnn(bytes), /无效/u);
});

test('多音字候选只在词阈值达标时转换，并保持float32相等边界', async () => {
  const { selectNativePolyphonyCandidate } = await import('../native_polyphony_rnn.mjs');
  const thresholds = new Map([['行', Math.fround(0.7)]]), label = 'h%aa_l%ng_h';
  assert.equal(selectNativePolyphonyCandidate(thresholds, '行', { label, confidence: 0.7 }), 'h aa_l ng_h');
  assert.equal(selectNativePolyphonyCandidate(thresholds, '行', { label, confidence: 0.69 }), null);
  assert.equal(selectNativePolyphonyCandidate(thresholds, '银行', { label, confidence: 1 }), null);
  for (const label of ['O', 'o', 'UNI', 'uni']) assert.equal(selectNativePolyphonyCandidate(thresholds, '行', { label, confidence: 1 }), null);
  assert.throws(() => selectNativePolyphonyCandidate(thresholds, '行', { label, confidence: NaN }), /无效/u);
});

test('压缩Trie直接查询保持最长前缀、兄弟节点和不匹配终止', () => {
  const bytes = Buffer.alloc(68);
  bytes.writeUInt16LE(1); bytes.writeUInt16LE(1, 12); bytes.writeUInt32LE(2, 20);
  bytes.writeUInt32LE(3, 28); bytes.writeUInt32LE(64, 40); bytes.writeUInt16LE(256, 48);
  bytes.writeUInt32LE(0x560061, 52); bytes.writeUInt32LE(0x10061, 56); bytes.writeUInt32LE(0x30062, 60);
  bytes.set([0, 2, 1, 2], 64);
  const trie = parseNativeVocabTrie(bytes);
  assert.deepEqual(trie.lookup('aa'), { index: 0, matched: 2 });
  assert.deepEqual(trie.lookup('abx'), { index: 1, matched: 2 });
  for (const text of ['a', 'ac', 'b']) assert.deepEqual(trie.lookup(text), { index: -1, matched: 0 });
  for (const text of ['', '\0', 'a'.repeat(513), null]) assert.throws(() => trie.lookup(text), /无效/u);
  assert.equal(trie.wordAt(0), 'aa'); assert.equal(trie.wordAt(1), 'ab');
  assert.deepEqual([...trie.words()], [{ index: 0, word: 'aa' }, { index: 1, word: 'ab' }]);
});
