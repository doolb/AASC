import test from 'node:test';
import assert from 'node:assert/strict';
import { createNativeFstWhitelist } from '../native_fst_whitelist.mjs';

// 人工构造一/一二两条重叠路径，第二条经过空转移；不包含真实模型内容。
function fixture() {
  const symbols = ['*ALTCHAIN*', '</noun%COST=0%POS=0%NOFST=0>', '一', '二'];
  const alphabet = { arity: 2, node: { items: symbols.map((value) => ({ codes: Array.from(value, (c) => c.codePointAt(0)) })) },
    pairs: [[2, 2], [3, 0], [4, 4], [5, 5]] };
  const graph = { labels: Uint32Array.from([2, 1, 0, 3, 1]), targets: Uint32Array.from([1, 4, 2, 3, 4]),
    flags: Uint8Array.from([1, 2, 1, 1, 3]), firstArc: Uint32Array.from([0, 1, 3, 4, 0xffffffff]),
    degrees: Uint32Array.from([1, 2, 1, 1, 0]) };
  return { alphabet, graph };
}

test('白名单选择最左最长的非重叠跨度并按 UTF16 计数', () => {
  const { graph, alphabet } = fixture(), matcher = createNativeFstWhitelist(graph, alphabet);
  assert.deepEqual(matcher.findMatches('😀一二，一一二。'), [[2, 2], [5, 1], [6, 2]]);
  assert.deepEqual(matcher.findMatches('无匹配'), []);
  assert.equal(matcher.classification(matcher.alt), 8);
  assert.equal(matcher.classification(matcher.end), 9);
  assert.equal(matcher.classification(2), 5);
});

test('白名单拒绝未知结构和超预算，不返回部分结果', () => {
  let { graph, alphabet } = fixture();
  assert.throws(() => createNativeFstWhitelist(graph, alphabet).findMatches('一二', { maximumSteps: 1 }), /预算/);
  assert.throws(() => createNativeFstWhitelist(graph, alphabet).findMatches('一\0'), /输入/);
  graph.flags[1] = 0;
  assert.throws(() => createNativeFstWhitelist(graph, alphabet), /结构/);
  ({ graph, alphabet } = fixture()); alphabet.pairs[2] = [4, 5];
  assert.throws(() => createNativeFstWhitelist(graph, alphabet), /结构/);
  ({ graph, alphabet } = fixture()); graph.targets[0] = 99;
  assert.throws(() => createNativeFstWhitelist(graph, alphabet), /结构/);
});

test('根索引保留同标签的多个目标，有根空转移时退回闭包', () => {
  let { graph, alphabet } = fixture();
  graph = { labels: Uint32Array.from([2, 2, 1]), targets: Uint32Array.from([1, 2, 3]),
    flags: Uint8Array.from([0, 1, 3]), firstArc: Uint32Array.from([0, 0xffffffff, 2, 0xffffffff]),
    degrees: Uint32Array.from([2, 0, 1, 0]) };
  assert.deepEqual(createNativeFstWhitelist(graph, alphabet).findMatches('一'), [[0, 1]]);
  graph = { labels: Uint32Array.from([0, 2, 1]), targets: Uint32Array.from([1, 2, 3]),
    flags: Uint8Array.from([1, 1, 3]), firstArc: Uint32Array.from([0, 1, 2, 0xffffffff]),
    degrees: Uint32Array.from([1, 1, 1, 0]) };
  assert.deepEqual(createNativeFstWhitelist(graph, alphabet).findMatches('一'), [[0, 1]]);
});
