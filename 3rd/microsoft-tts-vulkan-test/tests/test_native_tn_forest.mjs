import test from 'node:test';
import assert from 'node:assert/strict';
import { pruneTnForest } from '../native_tn_forest.mjs';
const leaf = (cost = 0) => ({ type: 'sequence', cost, children: [] });
test('共享叶按引用计数；保留首候选和原同分排序，不修改调用方', () => {
  const forest = { root: 4, nodes: [leaf(100), leaf(1), leaf(1), leaf(1), { type: 'choice', cost: 100, children: [0, 1, 2, 3] }] };
  const before = structuredClone(forest), actual = pruneTnForest(forest);
  assert.deepEqual(actual.nodes[4].children, [0, 2, 3, 1]);
  assert.equal(actual.expandedSize, 5);
  assert.deepEqual(forest, before);
});
test('同代价超预算候选最终只保留首项', () => {
  const actual = pruneTnForest({ root: 1, nodes: [leaf(), { type: 'choice', cost: 0, children: Array(2001).fill(0) }] });
  assert.equal(actual.nodes[1].active, 1);
  assert.equal(actual.expandedSize, 2);
});
test('纯序列不因超过目标规模而删掉内容', () => {
  const actual = pruneTnForest({ root: 1, nodes: [leaf(), { type: 'sequence', cost: 0, children: Array(2001).fill(0) }] });
  assert.equal(actual.nodes[1].active, 2001);
  assert.equal(actual.expandedSize, 2001);
});
test('拒绝非法节点、空选择、循环与超预算', () => {
  for (const forest of [null, { root: 0, nodes: [] }, { root: 0, nodes: [{ type: 'choice', cost: 0, children: [] }] },
    { root: 0, nodes: [{ type: 'sequence', cost: 0, children: [0] }] },
    { root: 0, nodes: [leaf(), leaf()] }, { root: 0, nodes: [leaf(65536)] }, { root: 1, nodes: [leaf()] },
    { root: 0, nodes: [{ type: 'sequence', cost: 0, children: [1] }] },
    { root: 1, nodes: [leaf(), { type: 'sequence', cost: 0, children: Array(32768).fill(0) }] }]) {
    assert.throws(() => pruneTnForest(forest), /森林/);
  }
});
