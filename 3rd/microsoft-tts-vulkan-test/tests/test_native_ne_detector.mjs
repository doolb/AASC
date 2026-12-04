import test from 'node:test';
import assert from 'node:assert/strict';
import { selectNativeNeScope, findNativeNe } from '../native_ne_detector.mjs';

test('特殊类别从完整最低代价路径选择，保留同分次序', () => {
  const network = { ruleOutput: (rule) => ({ scope: ['root', 'first', 'second'][rule] }) };
  const graph = { root: 0, nodes: [
    { type: 2, cost: 0, rule: 0, scopeFlag: 0, children: [1, 2] },
    { type: 0, cost: 3, rule: 1, scopeFlag: 1, children: [] },
    { type: 0, cost: 3, rule: 2, scopeFlag: 1, children: [] }
  ] };
  assert.equal(selectNativeNeScope(network, graph), 'first');
  graph.nodes[2].cost = 2;
  assert.equal(selectNativeNeScope(network, graph), 'second');
  graph.nodes[0].type = 1;
  assert.throws(() => selectNativeNeScope(network, graph), /多个作用域/u);
  assert.throws(() => findNativeNe(network, '', {}), /输入/u);
});
