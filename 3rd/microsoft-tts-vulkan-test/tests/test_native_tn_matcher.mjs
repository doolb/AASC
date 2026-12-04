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

test('TN 前缀识别去重零代价递归，明确限制状态/步骤及16位代价', () => {
  assert.equal(recognizeTnPrefix(grammar({ recursive: true }), 'ab').consumed, 2);
  assert.throws(() => recognizeTnPrefix(grammar(), 'ab', { maximumStates: 1 }), /状态预算/u);
  assert.throws(() => recognizeTnPrefix(grammar(), 'ab', { maximumSteps: 1 }), /步骤预算/u);
  assert.throws(() => recognizeTnPrefix(grammar({ costly: true }), 'ab'), /16位/u);
});

test('TN 前缀识别拒绝无界输入且不吞掉尚未实现的词汇分支', () => {
  for (const text of ['', null, 'a\0b', 'a'.repeat(1025)]) assert.throws(() => recognizeTnPrefix(grammar(), text), /输入无效/u);
  for (const options of [{ mode: -1 }, { maximumStates: 60001 }, { maximumSteps: Infinity }, { scope: 'a\0' }]) {
    assert.throws(() => recognizeTnPrefix(grammar(), 'a', options), /输入无效/u);
  }
  const network = grammar(); network.matchLiterals = () => { throw new Error('词汇上下文尚未实现'); };
  assert.throws(() => recognizeTnPrefix(network, 'ab'), /尚未实现/u);
});
