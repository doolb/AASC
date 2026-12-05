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

test('TN 子规则掩码为零时放行，非零时要求低16位相交', () => {
  const bytes = fixture(); bytes.writeUInt16LE(2, 60 + 10);
  const network = parseNativeTnNetwork(bytes);
  assert.equal(network.acceptsRuleMask(0, 0), true);
  assert.equal(network.acceptsRuleMask(0, 1), false);
  assert.equal(network.acceptsRuleMask(0, 2), true);
  assert.equal(network.acceptsRuleMask(0, 0x10000), false);
  assert.throws(() => network.acceptsRuleMask(0, -1));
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

// 人工小图：一个状态，两条子规则边（中间禁用边）及一个字面转移。
function graphFixture() {
  const header = Buffer.alloc(60);
  header.write('7890338c86fbeb4084de7fb7add37406', 0, 'hex');
  header.writeUInt32LE(1, 16); header.writeUInt32LE(1, 20); header.writeUInt16LE(1, 24);
  [1, 4, 2, 3, 0, 0, 0].forEach((count, index) => header.writeUInt32LE(count, 28 + index * 4));
  const rule = Buffer.alloc(64); rule.writeUInt16LE(1, 8); rule.writeUInt16LE(4, 16);
  rule.writeUInt32LE(1, 32); rule.writeUInt32LE(17, 24); rule.writeUInt32LE(2, 48);
  const state = Buffer.alloc(12); state.writeUInt32LE(8, 4); state.writeUInt16LE(3, 8);
  const arcs = Buffer.alloc(64);
  for (let index = 0; index < 3; index += 1) {
    arcs.writeUInt16LE(index, index * 16); arcs.writeUInt16LE(65535, index * 16 + 2);
    arcs.writeUInt16LE(10 + index, index * 16 + 8); arcs.writeUInt16LE(20 + index, index * 16 + 10);
    arcs.writeUInt16LE(index === 1 ? 65535 : 5 + index, index * 16 + 12);
  }
  arcs.writeUInt16LE(3, 48); arcs.writeUInt16LE(65535, 50); arcs.writeUInt32LE(1, 52); arcs.writeUInt32LE(1, 60);
  const groups = Buffer.alloc(8); groups.writeUInt32LE(28); groups.writeUInt32LE(36, 4);
  const tokens = Buffer.alloc(84);
  for (let index = 0; index < 3; index += 1) {
    tokens.writeUInt32LE(1, index * 28 + 4); tokens.writeUInt32LE(17, index * 28 + 8);
    tokens.writeUInt32LE(0xffffffff, index * 28 + 24);
    tokens.writeUInt16LE(9, index * 28 + 12); tokens.writeUInt16LE(12 - index * 3, index * 28 + 20);
  }
  tokens.writeUInt32LE(1, 16);
  const strings = Buffer.from('\0OverallToplevel\0imaginary\0', 'utf16le');
  const lists = Buffer.alloc(48);
  lists.writeUInt32LE(4, 8); [0x12340000, 1, 2, 3].forEach((value, index) => lists.writeUInt32LE(value, 12 + index * 4));
  lists.writeUInt32LE(1, 28); lists.writeUInt32LE(0, 32);
  lists.writeUInt32LE(2, 36); lists.writeUInt32LE(1, 40); lists.writeUInt32LE(2, 44);
  const frame = (bytes) => { const prefix = Buffer.alloc(8); prefix.writeUInt32LE(1); prefix.writeUInt32LE(bytes.length, 4); return Buffer.concat([prefix, bytes]); };
  return Buffer.concat([header, rule, state, arcs, groups, tokens, frame(strings), frame(strings), frame(lists), Buffer.alloc(4)]);
}

test('TN 子规则边保留低16位索引、禁用代价、双方向及容量不足的部分结果', () => {
  const model = parseNativeTnNetwork(graphFixture());
  assert.equal(model.stateCount(0), 1);
  assert.equal(model.outputGroupForArc(0, 3), 1);
  assert.throws(() => model.outputGroupForArc(0, 0), /尚未实现/u);
  assert.throws(() => model.outputGroupForArc(0, 4), /格式无效/u);
  assert.deepEqual(model.transitions(0, 0), { status: 0, entries: [{ label: 10, target: 65535, cost: 5 }, { label: 12, target: 65535, cost: 7 }] });
  assert.deepEqual(model.transitions(0, 0, true, 1), { status: 122, entries: [{ label: 20, target: 65535, cost: 5 }] });
  assert.deepEqual(model.transitions(0, 0, false, 0), { status: 122, entries: [] });
  for (const args of [[1, 0], [0, 1], [0, -1], [0, 0, 1], [0, 0, false, -1], [0, 0, false, 65536]]) assert.throws(() => model.transitions(...args), /格式无效/u);
});

test('TN 顶层域匹配严格区分模式、空域和空字符串，普通规则直接放行', () => {
  const bytes = graphFixture(), model = parseNativeTnNetwork(bytes);
  assert.equal(model.acceptsScope(0, 0, 'imaginary'), true);
  assert.equal(model.acceptsScope(0, 2, 'imaginary'), true);
  assert.equal(model.acceptsScope(0, 1, 'imaginary'), false);
  assert.equal(model.acceptsScope(0, 2, null), true);
  assert.equal(model.acceptsScope(0, 2, ''), false);
  assert.equal(model.acceptsScope(0, 2, 'Imaginary'), false);
  bytes.writeUInt32LE(0, 60 + 32);
  assert.equal(parseNativeTnNetwork(bytes).acceptsScope(0, 7, 'other'), true);
  assert.throws(() => model.acceptsScope(0, 1.5), /格式无效/u);
});

test('TN 字面项保留最小输出代价、ASCII大小写及输入位置和容量', () => {
  const model = parseNativeTnNetwork(graphFixture());
  const entry = { arc: 3, target: 65535, consumed: 9, cost: 6, flag: 0 };
  assert.deepEqual(model.literalInputs(0, 0), ['imaginary']);
  assert.deepEqual(model.matchLiterals(0, 0, 'IMAGINARY'), { status: 0, entries: [entry] });
  assert.deepEqual(model.matchLiterals(0, 0, '!imaginary', 1), { status: 0, entries: [entry] });
  assert.deepEqual(model.matchLiterals(0, 0, 'imaginary', 0, 0), { status: 0x80004005, entries: [] });
  assert.deepEqual(model.matchLiterals(0, 0, 'imaginar'), { status: 0, entries: [] });
  assert.deepEqual(model.matchLiterals(0, 0, 'imaginary', 9), { status: 0, entries: [] });
  for (const args of [[0, 0, 'a\0'], [0, 0, 'a', 2], [0, 0, 'a', 0, -1]]) assert.throws(() => model.matchLiterals(...args), /格式无效/u);
});

test('TN 拒绝跨表坏引用及尚未复刻的上下文分支', () => {
  const mutations = [
    (b) => b.writeUInt32LE(99, 64),
    (b) => b.writeUInt32LE(999, 72),
    (b) => b.writeUInt32LE(9, 128),
    (b) => b.writeUInt16LE(65535, 132)
  ];
  for (const mutate of mutations) { const bytes = graphFixture(); mutate(bytes); const model = parseNativeTnNetwork(bytes); assert.throws(() => model.transitions(0, 0), /格式无效/u); }
  const bytes = graphFixture(); bytes.writeUInt32LE(2, 60 + 64 + 12 + 64 + 8 + 4);
  assert.throws(() => parseNativeTnNetwork(bytes).matchLiterals(0, 0, 'imaginary'), /尚未实现/u);
});


test('TN 输出组保留有序多候选、各自代价和禁用后的空序列', () => {
  const bytes = graphFixture(), offset = 60 + 64 + 12 + 64 + 8;
  const tree = parseNativeTnNetwork(bytes).outputGroup(1, 'x');
  assert.equal(tree.type, 2); assert.deepEqual(tree.children.map((node) => [node.text, node.cost]), [['imaginary', 9], ['imaginary', 6]]);
  bytes.writeUInt16LE(65535, offset + 28 + 20);
  const leaf = parseNativeTnNetwork(bytes).outputGroup(1, '!abc', 1, 3);
  assert.equal(leaf.type, 0); assert.equal(leaf.start, 1); assert.equal(leaf.end, 3);
  bytes.writeUInt16LE(65535, offset + 56 + 20);
  assert.equal(parseNativeTnNetwork(bytes).outputGroup(1, '').type, 1);
});

test('TN 输出首字母转换及输入复制遵循原UTF16空白，保留特殊停顿与跨度', () => {
  const bytes = graphFixture(), offset = 60 + 64 + 12 + 64 + 8;
  bytes.writeUInt32LE(1, offset);
  assert.equal(parseNativeTnNetwork(bytes).outputGroup(0, ' \tab c\r ').text, 'Ab c');
  assert.equal(parseNativeTnNetwork(bytes).outputGroup(0, '\u00a0abc').text, 'Abc');
  assert.equal(parseNativeTnNetwork(bytes).outputGroup(0, ' \t ').text, '');
  assert.equal(parseNativeTnNetwork(bytes).outputGroup(0, '\u0085abc\u3000').text, 'Abc');
  assert.equal(parseNativeTnNetwork(bytes).outputGroup(0, '\ufeffabc').text, '\ufeffabc');
  bytes.writeUInt32LE(5, offset); bytes.writeUInt32LE(2, offset + 4);
  const leaf = parseNativeTnNetwork(bytes).outputGroup(0, '  abc ');
  assert.equal(leaf.text, 'abc '); assert.equal(leaf.break, 3);
  bytes.writeUInt32LE(0, offset + 4);
  assert.throws(() => parseNativeTnNetwork(bytes).outputGroup(0, 'a'), /尚未实现/u);
});

test('TN 输出拒绝坏属性引用和非法跨度，每次返回独立结果', () => {
  const bytes = graphFixture(), model = parseNativeTnNetwork(bytes);
  const tree = model.outputGroup(1, 'a'); tree.children[0].text = 'changed';
  assert.equal(model.outputGroup(1, 'a').children[0].text, 'imaginary');
  for (const args of [[99, 'a'], [0, 'a', 0, 2], [0, 'a', 1, 0], [0, 'a\0']]) assert.throws(() => model.outputGroup(...args), /格式无效/u);
  bytes.writeUInt32LE(0, 60 + 64 + 12 + 64 + 8 + 24);
  assert.throws(() => parseNativeTnNetwork(bytes).outputGroup(0, 'a'), /格式无效/u);
});

test('版本 0 网络必须显式请求，默认规范化网络仍只接受版本 1',()=>{
  const bytes=fixture();bytes.writeUInt32LE(0,16);bytes.writeUInt32LE(0,20);
  assert.throws(()=>parseNativeTnNetwork(bytes));
  assert.deepEqual(parseNativeTnNetwork(bytes,'ZhCN',{expectedVersion:0}).versions,[0,0]);
  bytes.writeUInt32LE(1,20);assert.throws(()=>parseNativeTnNetwork(bytes,'ZhCN',{expectedVersion:0}));
  assert.throws(()=>parseNativeTnNetwork(bytes,'ZhCN',{expectedVersion:2}));
});
