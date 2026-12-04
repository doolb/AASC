import test from 'node:test';
import assert from 'node:assert/strict';
import { parseNativePosDefinitions, analyzeNativePosWords, tagNativePosTokens, prepareNativePosCandidates } from '../native_pos_definitions.mjs';

// 人工完整8位Huffman树；词性名称/父链都是夹具，不含私有资源数据。
function fixture() {
  const huffman = Buffer.alloc(12 + 256 * 2 + 511 * 4);
  huffman.writeUInt32LE(256); huffman.writeUInt32LE(511, 4);
  for (let i = 0; i < 256; i += 1) {
    huffman.writeUInt16LE(i, 12 + i * 2); huffman.writeUInt16LE(65535, 524 + i * 4);
  }
  let next = 256;
  const branch = (start, size) => {
    if (size === 1) return start;
    const left = branch(start, size / 2), right = branch(start + size / 2, size / 2), id = next++;
    huffman.writeUInt16LE(left, 524 + id * 4); huffman.writeUInt16LE(right, 526 + id * 4); return id;
  };
  huffman.writeUInt32LE(branch(0, 256), 8);
  const names = ['POS', 'unknown', 'noun', 'variant', 'other'], parents = [65535, 0, 0, 2, 65535];
  const bits = [], records = Buffer.alloc(names.length * 10);
  names.forEach((name, id) => {
    records.writeUInt16LE(id, id * 10); records.writeUInt16LE(parents[id], id * 10 + 4);
    records.writeUInt32LE(bits.length, id * 10 + 6);
    for (const code of [...Buffer.from(name), 0]) for (let i = 7; i >= 0; i -= 1) bits.push(code >>> i & 1);
  });
  const stream = Buffer.alloc(Math.ceil(bits.length / 32) * 4);
  bits.forEach((bit, index) => { stream[index >>> 3] |= bit << (index & 7); });
  const startHuffman = 0xa4, startRecords = startHuffman + huffman.length;
  const startStream = Math.ceil((startRecords + records.length) / 4) * 4;
  const bytes = Buffer.alloc(startStream + stream.length);
  bytes.write('b3884aeedc2938408c6c6aab8ba3724c', 0, 'hex'); bytes.writeUInt32LE(bytes.length, 0x24);
  for (const [field, start, data] of [[0x68, startHuffman, huffman], [0x78, startRecords, records], [0x88, startStream, stream]]) {
    bytes.writeUInt32LE(start, field); bytes.writeUInt32LE(data.length, field + 4); data.copy(bytes, start);
  }
  const bases = Buffer.alloc(8); bases.writeUInt32LE(2); bases.writeUInt16LE(1, 4); bases.writeUInt16LE(2, 6);
  return { bytes, bases, startRecords, startHuffman };
}

test('属性位流独立解码，基础标签沿父链继承，非POS属性排除', () => {
  const { bytes, bases } = fixture(), parsed = parseNativePosDefinitions(bytes, bases);
  assert.equal(parsed.defaultTag, 1); assert.equal(parsed.entries.length, 3);
  assert.equal(parsed.base(3), 2); assert.equal(parsed.base(99), 1);
  assert.equal(parsed.entries.find((entry) => entry.id === 3).hasBase, true);
  assert.equal(parsed.isBase(3), false); assert.equal(parsed.isBase(2), true); assert.equal(parsed.isBase(undefined), false);
  bytes.fill(0); bases.fill(0); assert.equal(parsed.attributes[3].name, 'variant');
});

test('属性父链环、重复基础标签和坏Huffman树明确拒绝', () => {
  const a = fixture(); a.bytes.writeUInt16LE(3, a.startRecords + 3 * 10 + 4);
  assert.throws(() => parseNativePosDefinitions(a.bytes, a.bases), /格式无效/u);
  const b = fixture(); b.bases.writeUInt16LE(1, 6);
  assert.throws(() => parseNativePosDefinitions(b.bytes, b.bases), /格式无效/u);
  const c = fixture(); c.bytes.writeUInt16LE(510, c.startHuffman + 524 + 510 * 4);
  assert.throws(() => parseNativePosDefinitions(c.bytes, c.bases), /格式无效/u);
  const d = fixture(); d.bytes.writeUInt32LE(0xffffffff, d.startRecords + 6);
  assert.throws(() => parseNativePosDefinitions(d.bytes, d.bases), /格式无效/u);
});

test('词性资源截断与丢失unknown基础定义不产生默认猜测', () => {
  const { bytes, bases } = fixture();
  for (const end of [0, 16, 0xa3, bytes.length - 1]) assert.throws(() => parseNativePosDefinitions(bytes.subarray(0, end), bases), /格式无效/u);
  bases.writeUInt16LE(3, 4);
  assert.throws(() => parseNativePosDefinitions(bytes, bases), /格式无效/u);
});


test('规则式POS串联候选分类、未知词规则和首个变体回填，不改调用方', () => {
  const { bytes, bases } = fixture(), definitions = parseNativePosDefinitions(bytes, bases);
  const tokens = [
    { word: 'x', tag: 65535, kind: 0, candidates: [2], variants: [3, 2] },
    { word: 'x', tag: 1, kind: 0, candidates: [], variants: [] },
    { word: 'x', tag: 3, kind: 3, candidates: [2], variants: [] }
  ];
  const before = structuredClone(tokens), rules = { lexical: [{ opcode: 0x101, from: 1, to: 2, arg: 0, text: '' }], context: [] };
  const result = tagNativePosTokens(tokens, definitions, rules);
  assert.deepEqual(result.map((token) => [token.tag, token.kind]), [[3, 3], [2, 2], [1, 3]]);
  assert.deepEqual(tokens, before);
  assert.deepEqual(tagNativePosTokens([tokens[1]], definitions, rules, { preserveTag: true }).map((token) => token.tag), [1]);
});

test('规则式POS关闭上下文且保留固定无候选标签，拒绝无效配置', () => {
  const { bytes, bases } = fixture(), definitions = parseNativePosDefinitions(bytes, bases);
  const tokens = [{ word: 'x', tag: 3, kind: 3, candidates: [], variants: [] }];
  const rules = { lexical: [], context: [] };
  assert.equal(tagNativePosTokens(tokens, definitions, rules, { context: false })[0].tag, 3);
  assert.throws(() => tagNativePosTokens(tokens, definitions, rules, { context: 1 }), /格式无效/u);
  assert.throws(() => tagNativePosTokens([{ ...tokens[0], variants: [-1] }], definitions, rules), /格式无效/u);
});

test('POS候选按属性组最大有效ID选择、保序去重并排除unknown', () => {
  const { bytes, bases } = fixture(), definitions = parseNativePosDefinitions(bytes, bases);
  const groups = [null, [4, 3, 2], [1], [2]];
  const lexicon = { lookup: () => [{ kind: 1, value: 'phone' }, { kind: 3, value: '\u0001\u0002\u0003\u0001' }],
    attributeGroup: (id) => groups[id] };
  assert.deepEqual(prepareNativePosCandidates(lexicon, 'word', definitions), { variants: [3, 2], candidates: [2] });
  lexicon.lookup = () => null;
  assert.deepEqual(prepareNativePosCandidates(lexicon, 'absent', definitions), { variants: [], candidates: [] });
});


test('同语言词序列保留未知词空发音并验证候选变体到发音的连接', () => {
  const { bytes, bases } = fixture(), definitions = parseNativePosDefinitions(bytes, bases);
  const lexicon = {
    lookup: (word) => word === 'known' ? [{ kind: 3, value: '\u0001' }] : null,
    attributeGroup: () => [3],
    pronunciations: (word) => word === 'known' ? [{ phones: 'specific', groups: [[3]] }] : []
  };
  const words = ['known', 'absent'], rules = { lexical: [], context: [] };
  const result = analyzeNativePosWords(words, lexicon, definitions, rules);
  assert.deepEqual(result.map(({ tag, kind, phones }) => [tag, kind, phones]), [[3, 3, 'specific'], [1, 2, null]]);
  assert.deepEqual(words, ['known', 'absent']);
  assert.deepEqual(analyzeNativePosWords([], lexicon, definitions, rules), []);
  for (const input of [null, [''], ['a'.repeat(128)], ['\u0001'], Array(4097).fill('x')]) {
    assert.throws(() => analyzeNativePosWords(input, lexicon, definitions, rules), /输入无效/u);
  }
});


test('RNN写回保护固定词性、候选集合及未知词的已有词法结果', () => {
  const { bytes, bases } = fixture(), definitions = parseNativePosDefinitions(bytes, bases);
  const words = ['ÄREAD', 'ambiguous', 'rejected', 'absent'];
  const tokens = words.map((word, index) => ({ word, tag: 1, kind: 0,
    candidates: index === 0 ? [2] : index === 3 ? [] : [2, 1], variants: index === 0 ? [3] : index === 3 ? [] : [3, 1] }));
  const snapshot = structuredClone(tokens);
  const rules = { lexical: [{ opcode: 0x101, from: 1, to: 2, arg: 0, text: '' }], context: [] };
  const rnnModel = { predict: (input) => { assert.equal(input[0], 'Äread'); return ['1', '1', '4', '1']; } };
  assert.deepEqual(tagNativePosTokens(tokens, definitions, rules, { rnnModel }).map(({ tag }) => tag), [3, 1, 3, 2]);
  assert.deepEqual(tokens, snapshot);
  assert.throws(() => tagNativePosTokens(tokens, definitions, rules, { rnnModel, preserveTag: true }), /无效/u);
});
