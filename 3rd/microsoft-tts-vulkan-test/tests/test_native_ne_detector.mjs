import test from 'node:test';
import assert from 'node:assert/strict';
import { selectNativeNeScope, selectNativeNeOutput, findNativeNe } from '../native_ne_detector.mjs';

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

test('特殊类别属性仅取选中顶层作用域，忽略内层属性', () => {
  const network = { ruleOutput: () => ({ scope: 'sp:test' }) };
  const attribute = (group, value) => [group & 255, group >> 8, value & 255, value >> 8, 0, 0, 0, 0, 1, 0, 0, 0];
  const graph = { root: 0, nodes: [
    { type: 1, cost: 0, rule: 0, scopeFlag: 1, attributes: [attribute(2, 81), attribute(3, 9)], children: [1] },
    { type: 0, cost: 0, rule: 1, scopeFlag: 0, attributes: [attribute(2, 42)], children: [] }
  ] };
  assert.deepEqual(selectNativeNeOutput(network, graph), { scope: 'sp:test', attributes: [{ group: 2, value: 81 }, { group: 3, value: 9 }] });
  graph.nodes[0].attributes = [[0]];
  assert.throws(() => selectNativeNeOutput(network, graph), /属性无效/u);
  graph.nodes[0].attributes = [attribute(2, 81)]; graph.nodes[0].attributes[0][8] = 2;
  assert.throws(() => selectNativeNeOutput(network, graph), /尚未支持/u);
});

test('实体首命中可按指定词性组返回标签，缺失时保留65535', () => {
  const attribute = [7, 0, 42, 0, 0, 0, 0, 0, 1, 0, 0, 0];
  const network = {
    acceptsScope: () => true, acceptsRuleMask: () => true, canStart: () => true,
    transitions: (rule, state) => ({ entries: rule === 0 && state === 0 ? [{ label: 1, target: 65535, cost: 0 }] : [] }),
    matchLiterals: (rule, _state, text, offset) => ({ entries: rule === 1 && text[offset] === 'a' ?
      [{ arc: 0, target: 65535, consumed: 1, cost: 0 }] : [] }),
    ruleOutput: (rule) => ({ scope: rule === 1 ? 'sp:test' : '', top: rule === 1, output: false,
      order: [], inheritance: [], script: '', attributes: rule === 1 ? [attribute] : [] }),
    outputGroupForArc: () => 0,
    outputGroup: (_group, _text, start, end) => ({ type: 0, text: 'a', cost: 0, break: 0, start, end, attributes: [], children: [] })
  };
  assert.deepEqual(findNativeNe(network, 'a', { posAttributeId: 7 }), { start: 0, length: 1, category: 'sp:test', tag: 42 });
  assert.equal(findNativeNe(network, 'a', { posAttributeId: 0 }).tag, 65535);
  assert.deepEqual(findNativeNe(network, 'a'), { start: 0, length: 1, category: 'sp:test' });
  assert.throws(() => findNativeNe(network, 'a', { maximumTotalSteps: 1 }), /预算/u);
});
