/** 原 DLL 0x1800dca80 剩余停顿预处理阶段与非零状态锁单元测试。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { applyNativeExplicitBreak, applyNativeBreakFlag, applyNativeGroupBind } from '../native_break_preprocess.mjs';
import { applyNativePunctuationChain } from '../native_punctuation_chain.mjs';
import { applyNativeQuoteChain } from '../native_quote_chain.mjs';
import { applyNativeSentenceEnd } from '../native_sentence_end.mjs';

const makeWord = (overrides = {}) => ({
  kind: 0, subtype: -1, skip: 0, special: 0, attributeType: 0,
  guardA: 0, guardB: 0, hasPron: 1, pronNonempty: 1, pronPointer: 1,
  syllables: 2, state: 2, level: 0, marker: 0, stateLocked: 0,
  boundary: 0, boundaryLocked: 0, hasBreakFlag: 0, groupId: null,
  ...overrides
});

test('0dcd40 显式 break 覆盖 -6..-1 强度、前词回溯、状态锁与边界锁', () => {
  const cases = [
    [-1, false, { state: 1, level: 0 }],
    [-2, false, { state: 2, level: 0 }],
    [-3, false, { state: 3, level: 1 }],
    [-4, false, { state: 4, level: 3 }],
    [-5, false, { state: 5, level: 7 }],
    [-6, false, { state: 5, level: 0 }],
    [-6, true, { state: 6, level: 0 }]
  ];
  for (const [strength, isParagraphBreak, expected] of cases) {
    const words = [
      makeWord(),
      makeWord({ kind: 1, subtype: 1, hasPron: 0, attributeType: -1 }),
      makeWord({ kind: 3, skip: 1, hasPron: 0, attributeType: -1, explicitBreak: { strength, boundary: 1005 } })
    ];
    const out = applyNativeExplicitBreak(words, { isParagraphBreak });
    assert.equal(out[0].state, expected.state);
    assert.equal(out[0].level, expected.level);
    assert.equal(out[0].stateLocked, 1);
    assert.equal(out[0].guardB, 1);
    assert.equal(out[0].boundary, 1005);
    assert.equal(out[0].boundaryLocked, 1);
  }
  // 句首静音无前词时不修改任何词。
  const leading = [makeWord({ kind: 3, skip: 1, hasPron: 0, explicitBreak: { strength: -4 } }), makeWord()];
  assert.equal(applyNativeExplicitBreak(leading)[1].stateLocked, 0);
});

test('0dd1ec 标点链遵守前置非零状态锁，并拒绝 guardB 与 stateLocked 不一致', () => {
  const locked = [
    makeWord({ state: 1, level: 0, stateLocked: 1, guardB: 1 }),
    makeWord({ kind: 1, subtype: 1, hasPron: 0, attributeType: -1 }),
    makeWord({ state: 3, level: 1, stateLocked: 1, guardB: 1 }),
    makeWord({ kind: 1, subtype: 5, hasPron: 0, attributeType: -1 })
  ];
  const out = applyNativePunctuationChain(locked, { tableCount: 0, sentenceType: 0, endMode: 0 });
  // 中间逗号与句末句号均写入 marker，但不覆盖已锁定前词的 state/level。
  assert.equal(out[0].state, 1);
  assert.equal(out[0].level, 0);
  assert.equal(out[1].marker, 1);
  assert.equal(out[2].state, 3);
  assert.equal(out[2].level, 1);
  assert.equal(out[3].marker, 2);
  assert.throws(() => applyNativePunctuationChain([makeWord({ stateLocked: 1, guardB: 0 })], { tableCount: 0, sentenceType: 0, endMode: 0 }));
});

test('0dd694 标志停顿仅在无锁时生效，0de1a4 词组绑定仅作用于同非零 groupId 相邻词', () => {
  const flagged = applyNativeBreakFlag([
    makeWord({ hasBreakFlag: 1, stateLocked: 0 }),
    makeWord({ hasBreakFlag: 1, stateLocked: 1, guardB: 1, state: 2, level: 0 }),
    makeWord({ hasBreakFlag: 0, stateLocked: 0 })
  ]);
  assert.deepEqual(flagged.map((w) => [w.state, w.level]), [[4, 4], [2, 0], [2, 0]]);

  const grouped = applyNativeGroupBind([
    makeWord({ groupId: 7, state: 3 }),
    makeWord({ groupId: 7, state: 4 }),
    makeWord({ groupId: 8, state: 2 }),
    makeWord({ groupId: 0, state: 2 }),
    makeWord({ groupId: 0, state: 2 })
  ]);
  assert.equal(grouped[0].state, 1);
  assert.equal(grouped[0].stateLocked, 1);
  assert.equal(grouped[0].guardB, 1);
  assert.equal(grouped[1].state, 4);
  assert.equal(grouped[1].stateLocked, 0);
  assert.equal(grouped[3].state, 2);
  assert.equal(grouped[3].stateLocked, 0);
});

test('0dca80 完整多阶段串联保留前置显式锁与后置词组绑定', () => {
  const input = [
    makeWord({ groupId: 10 }),
    makeWord({ groupId: 10 }),
    makeWord({ kind: 3, skip: 1, hasPron: 0, pronNonempty: 0, pronPointer: 0, attributeType: -1, explicitBreak: { strength: -3 } }),
    makeWord({ hasBreakFlag: 1 }),
    makeWord()
  ];
  const s1 = applyNativeExplicitBreak(input);
  const s2 = applyNativePunctuationChain(s1, { tableCount: 0, sentenceType: 0, endMode: 0 });
  const s3 = applyNativeQuoteChain(s2, [], 10000);
  const s4 = applyNativeSentenceEnd(s3, 0);
  const s5 = applyNativeBreakFlag(s4);
  const s6 = applyNativeGroupBind(s5);
  assert.equal(s6[0].state, 1);
  assert.equal(s6[0].stateLocked, 1);
  assert.equal(s6[1].state, 3);
  assert.equal(s6[1].level, 1);
  assert.equal(s6[1].stateLocked, 1);
  assert.equal(s6[3].state, 4);
  assert.equal(s6[3].level, 4);
  assert.equal(s6[4].state, 5);
  assert.equal(s6[4].level, 7);
});
