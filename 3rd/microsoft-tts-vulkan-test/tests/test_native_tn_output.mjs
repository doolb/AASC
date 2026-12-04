import test from 'node:test';
import assert from 'node:assert/strict';
import { collectTnRawCandidates } from '../native_tn_output.mjs';

// 人工文法两次消费各输出两个候选，不包含任何原模型词条。
function fixture() {
  const recognition = { forest: { root: 2, nodes: [
    { id: 0, rule: 0, end: 0, sources: [{ kind: 'seed' }] },
    { id: 1, rule: 0, end: 1, sources: [{ kind: 'literal', previous: 0, arc: 0 }] },
    { id: 2, rule: 0, end: 2, sources: [{ kind: 'literal', previous: 1, arc: 1 }] }
  ] } };
  const network = {
    outputGroupForArc: (rule, arc) => { assert.equal(rule, 0); return arc; },
    outputGroup: (group, text, start, end) => {
      assert.equal(text, 'ab'); assert.equal(start, group); assert.equal(end, group + 1);
      return { type: 2, children: ['x', 'y', 'x'].map((value) => ({ type: 0, text: value })) };
    }
  };
  return { network, recognition };
}

test('TN 原始候选投影组合前驱与所有输出，去重文本且不修改来源图', () => {
  const { network, recognition } = fixture(), before = JSON.stringify(recognition);
  assert.deepEqual(collectTnRawCandidates(network, 'ab', recognition), ['xx', 'xy', 'yx', 'yy']);
  assert.equal(JSON.stringify(recognition), before);
  recognition.forest.root = null;
  assert.deepEqual(collectTnRawCandidates(network, 'ab', recognition), []);
});

test('TN 原始候选投影对子规则来源保留组合，对递归环和坏引用明确失败', () => {
  const { network, recognition } = fixture();
  recognition.forest.nodes[2].sources = [{ kind: 'child', previous: 1, child: 1 }];
  assert.deepEqual(collectTnRawCandidates(network, 'ab', recognition), ['xx', 'xy', 'yx', 'yy']);
  recognition.forest.nodes[2].sources[0].child = 2;
  assert.throws(() => collectTnRawCandidates(network, 'ab', recognition), /递归环/u);
  recognition.forest.nodes[2].sources[0].child = 99;
  assert.throws(() => collectTnRawCandidates(network, 'ab', recognition), /引用无效/u);
});

test('TN 原始候选投影限制候选数、深度、步骤及文本长度，不静默截断', () => {
  const { network, recognition } = fixture();
  for (const [options, message] of [[{ maximumCandidates: 1 }, /候选预算/u], [{ maximumDepth: 1 }, /深度预算/u],
    [{ maximumSteps: 1 }, /步骤预算/u], [{ maximumLength: 1 }, /文本预算/u]]) {
    assert.throws(() => collectTnRawCandidates(network, 'ab', recognition, options), message);
  }
  assert.throws(() => collectTnRawCandidates(network, 'ab', recognition, { maximumCandidates: 257 }), /预算无效/u);
  assert.throws(() => collectTnRawCandidates(network, 'ab', {}), /输入无效/u);
});

test('TN 原始候选投影保留空序列并拒绝未知节点及不支持的输出分支', () => {
  const { network, recognition } = fixture();
  network.outputGroup = () => ({ type: 1, children: [] });
  assert.deepEqual(collectTnRawCandidates(network, 'ab', recognition), ['']);
  network.outputGroup = () => ({ type: 8, children: [] });
  assert.throws(() => collectTnRawCandidates(network, 'ab', recognition), /类型无效/u);
  network.outputGroup = () => { throw new Error('上下文输出尚未实现'); };
  assert.throws(() => collectTnRawCandidates(network, 'ab', recognition), /尚未实现/u);
});
