import test from 'node:test';
import assert from 'node:assert/strict';
import { recognizeTnPrefix } from '../native_tn_matcher.mjs';

// 人工递归文法，仅测试识别契约与预算，不包含原私有规则或参考文本结果。
function grammar({ recursive = false, costly = false } = {}) {
  return {
    acceptsScope: (_rule, mode, scope) => mode === 2 && scope === 'sp:default',
    canStart: (_rule, text, offset) => text[offset] === 'a',
    transitions(rule, state) {
      if (state !== 0) return { entries: [] };
      if (rule === 0) return { entries: [{ label: 1, target: 65535, cost: 1 }] };
      return { entries: recursive ? [{ label: 1, target: 65535, cost: 0 }] : [] };
    },
    matchLiterals(rule, _state, text, offset) {
      if (rule !== 1) return { entries: [] };
      const entries = [];
      if (text.startsWith('a', offset)) entries.push({ target: 65535, consumed: 1, cost: 2 });
      if (text.startsWith('ab', offset)) entries.push({ target: 65535, consumed: 2, cost: costly ? 65535 : 9 });
      return { entries };
    }
  };
}

test('TN 前缀识别先取最长范围，再按研究文法累计代价，每次状态隔离', () => {
  const network = grammar();
  const value = recognizeTnPrefix(network, 'abc');
  assert.equal(value.matched, true); assert.equal(value.consumed, 2); assert.equal(value.cost, 10);
  const next = recognizeTnPrefix(network, 'ax');
  assert.equal(next.consumed, 1); assert.equal(next.cost, 3);
  const absent = recognizeTnPrefix(network, 'z');
  assert.equal(absent.matched, false); assert.equal(absent.consumed, 0); assert.equal(absent.cost, null);
  assert.equal(recognizeTnPrefix(network, 'abc', { scope: 'missing' }).matched, false);
});

test('TN 子规则掩码会阻止不相交的规则进入搜索', () => {
  const network = grammar(); network.acceptsRuleMask = (_rule, mask) => mask === 0 || Boolean(mask & 2);
  assert.equal(recognizeTnPrefix(network, 'a').matched, false);
  assert.equal(recognizeTnPrefix(network, 'a', { ruleMask: 2 }).matched, true);
  assert.equal(recognizeTnPrefix(network, 'a', { ruleMask: 0 }).matched, true);
  assert.throws(() => recognizeTnPrefix(network, 'a', { ruleMask: -1 }), /输入无效/u);
});

test('TN 前缀识别去重零代价递归，明确限制状态/步骤及16位代价', () => {
  assert.equal(recognizeTnPrefix(grammar({ recursive: true }), 'ab').consumed, 2);
  assert.throws(() => recognizeTnPrefix(grammar(), 'ab', { maximumStates: 1 }), /状态预算/u);
  assert.throws(() => recognizeTnPrefix(grammar(), 'ab', { maximumSteps: 1 }), /步骤预算/u);
  assert.equal(recognizeTnPrefix(grammar({ costly: true }), 'ab').consumed, 1);
});

test('TN 前缀识别拒绝无界输入且不吞掉尚未实现的词汇分支', () => {
  for (const text of ['', null, 'a\0b', 'a'.repeat(1025)]) assert.throws(() => recognizeTnPrefix(grammar(), text), /输入无效/u);
  for (const options of [{ mode: -1 }, { maximumStates: 60001 }, { maximumSteps: Infinity }, { scope: 'a\0' }]) {
    assert.throws(() => recognizeTnPrefix(grammar(), 'a', options), /输入无效/u);
  }
  const network = grammar(); network.matchLiterals = () => { throw new Error('词汇上下文尚未实现'); };
  assert.throws(() => recognizeTnPrefix(network, 'ab'), /尚未实现/u);
});


test('TN 来源图保留迟到歧义及更贵路径，最小代价只决定队列优先级', () => {
  const network = {
    acceptsScope: () => true, canStart: () => true,
    transitions(rule, state) {
      if (state !== 0) return { entries: [] };
      return { entries: rule === 0 ? [{ label: 1, target: 65535, cost: 0 }] :
        rule === 1 ? [{ label: 2, target: 65535, cost: 0 }] : [] };
    },
    matchLiterals(rule) {
      return { entries: rule === 0 ? [] : [
        { arc: 1, target: 65535, consumed: 1, cost: 1 },
        { arc: 2, target: 65535, consumed: 1, cost: 0 },
        { arc: 3, target: 65535, consumed: 1, cost: 0 }] };
    }
  };
  const result = recognizeTnPrefix(network, 'a', { keepForest: true });
  assert.equal(result.cost, 0);
  const complete = result.forest.nodes.find((node) => node.rule === 1 && node.state === 65535);
  assert.deepEqual(complete.sources.map((source) => source.kind), ['literal', 'literal', 'literal', 'child']);
  assert.deepEqual(complete.sources.filter((source) => source.kind === 'literal').map((source) => source.arc), [1, 2, 3]);
  const root = result.forest.nodes.find((node) => node.id === result.forest.root);
  assert.equal(root.sources[0].child, complete.id);
  assert.throws(() => recognizeTnPrefix(network, 'a', { keepForest: true, maximumLinks: 1 }), /候选预算/u);
  assert.equal(recognizeTnPrefix(network, 'a').forest, undefined);
});

test('TN 来源图保留递归环且可序列化，返回数据冻结并与下一次请求隔离', () => {
  const result = recognizeTnPrefix(grammar({ recursive: true }), 'ab', { keepForest: true });
  const nodes = result.forest.nodes;
  assert.ok(nodes.some((node) => node.sources.some((source) => source.child === node.id)));
  assert.ok(JSON.stringify(result).length < 10000);
  assert.throws(() => nodes[0].sources.push({ kind: 'seed' }), TypeError);
  assert.equal(recognizeTnPrefix(grammar(), 'z', { keepForest: true }).forest.root, null);
  for (const options of [{ keepForest: 1 }, { maximumLinks: 0 }, { maximumLinks: Infinity }]) {
    assert.throws(() => recognizeTnPrefix(grammar(), 'ab', options), /输入无效/u);
  }
});


test('根候选必须先满足输入带结束边界，不能只截取单词首字母', () => {
  const network = grammar(); network.acceptsEnd = (text, end) => end === text.length;
  assert.equal(recognizeTnPrefix(network, 'abc').matched, false);
  assert.equal(recognizeTnPrefix(network, 'ab').consumed, 2);
});

test('额外结束边界在选择最长根候选之前过滤', () => {
  const result = recognizeTnPrefix(grammar(), 'abc', { acceptEnd: (end) => end === 1 });
  assert.equal(result.matched, true);
  assert.equal(result.consumed, 1);
  assert.throws(() => recognizeTnPrefix(grammar(), 'abc', { acceptEnd: true }), /输入无效/u);
});
