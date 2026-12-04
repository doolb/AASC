import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTnForest, projectTnForest, renderTnForest, selectTnText } from '../native_tn_builder.mjs';
const recognition = () => ({ forest: { root: 1, nodes: [
  { id: 0, rule: 0, start: 0, end: 0, cost: 0, sources: [{ kind: 'seed', cost: 0 }] },
  { id: 1, rule: 0, start: 0, end: 1, cost: 2, sources: [
    { kind: 'literal', previous: 0, arc: 0, cost: 10 }, { kind: 'literal', previous: 0, arc: 1, cost: 2 },
    { kind: 'literal', previous: 0, arc: 2, cost: 12 }, { kind: 'literal', previous: 0, arc: 3, cost: 2 }
  ] }
] } });
const network = {
  outputGroupForArc: (_, arc) => arc,
  outputGroup: (arc, text, start, end) => ({ type: 0, text: String(arc), cost: 3, break: 0, start, end, attributes: [], children: [] }),
  ruleOutput: () => ({ top: false, output: false, script: '', attributes: [], order: [], inheritance: [] })
};
test('真实森林构造保留低代价新首项和头插替代链，输入不变', () => {
  const input = recognition(), before = structuredClone(input), result = buildTnForest(input, { prune: false });
  assert.deepEqual(result.nodes[result.root].children.map((id) => result.nodes[id].cost), [2, 2, 12, 10]);
  assert.deepEqual(input, before);
  assert.deepEqual(projectTnForest(network, 'x', result), ['0', '1', '2', '3']);
});
test('构造后的原剪枝保留首项，按候选实际代价排序', () => {
  const result = buildTnForest(recognition());
  assert.deepEqual(result.nodes[result.root].children.map((id) => result.nodes[id].cost), [2, 2, 10, 12]);
});
test('空来源不生成伪音节；未命中返回空森林', () => {
  const input = recognition(); input.forest.root = 0;
  assert.deepEqual(buildTnForest(input), { root: null, nodes: [] });
  assert.deepEqual(buildTnForest({ forest: { root: null, nodes: [] } }), { root: null, nodes: [] });
});
test('拒绝坏引用、重复节点、非法代价和递归来源', () => {
  const bad = [recognition(), recognition(), recognition(), recognition()];
  bad[0].forest.nodes[1].sources[0].previous = 99;
  bad[1].forest.nodes.push(bad[1].forest.nodes[0]);
  bad[2].forest.nodes[1].sources[0].cost = 65536;
  bad[3].forest.nodes[1].sources[0].previous = 1;
  for (const item of bad) assert.throws(() => buildTnForest(item), /TN构造/);
});
test('输出图保留规则属性和叶跨度，并拒绝未实现脚本', () => {
  const forest = buildTnForest(recognition());
  const renderer = { ...network, ruleOutput: () => ({ ...network.ruleOutput(), attributes: [[1, 2, 3]] }) };
  const graph = renderTnForest(renderer, 'x', forest), root = graph.nodes[graph.root];
  assert.deepEqual(root.attributes, [[1, 2, 3]]);
  assert.ok(graph.nodes.some((node) => node.type === 0 && node.start === 0 && node.end === 1 && node.textHex === '0031'));
  assert.throws(() => renderTnForest({ ...network, ruleOutput: () => ({ ...network.ruleOutput(), script: 'not supported' }) }, 'x', forest), /脚本/);
});
test('规则重排先压平同规则序列，再调整次序并保留空白边界叶', () => {
  const forest = { root: 4, nodes: [
    { type: 'sequence', rule: 1, cost: 0, arc: 0, start: 0, end: 1, children: [] },
    { type: 'sequence', rule: 2, cost: 0, arc: 1, start: 1, end: 2, children: [] },
    { type: 'sequence', rule: 3, cost: 0, arc: 2, start: 2, end: 3, children: [] },
    { type: 'sequence', rule: 0, cost: 0, start: 0, end: 2, children: [0, 1] },
    { type: 'sequence', rule: 0, cost: 0, start: 0, end: 3, children: [3, 2] }
  ] };
  const renderer = { ...network, ruleOutput: (rule) => ({ ...network.ruleOutput(), order: rule === 0 ? [2, 1, 0] : [] }) };
  const result = renderTnForest(renderer, 'abc', forest);
  assert.deepEqual(result.nodes[result.root].children.map((id) => result.nodes[id].textHex), ['0032', '0031', '0030']);
});

test('首结果按完整路径代价选择，空边界叶控制连接且使用原末尾空白集合', () => {
  const leaf = (text, cost = 0, boundary = 0) => ({ type: 0, textHex: Buffer.from(text, 'utf16le').swap16().toString('hex'), cost, break: boundary, children: [] });
  const graph = { root: 7, nodes: [leaf(' expensive ', 100), leaf(' A '), leaf('', 0, 3), leaf('B'), leaf('C', 0, 1), leaf('\u0085'),
    { type: 1, cost: 2, children: [1, 2, 3, 4, 5] }, { type: 2, cost: 0, children: [0, 6] }] };
  assert.equal(selectTnText(graph), 'A BC');
  assert.equal(selectTnText({ root: null, nodes: [] }), '');
  assert.throws(() => selectTnText({ root: 0, nodes: [{ type: 1, cost: 0, children: [0] }] }), /环/);
});
