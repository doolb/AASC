import test from 'node:test';
import assert from 'node:assert/strict';
import { applyNativePosContext, applyNativePosLexical, parseNativePosRules } from '../native_pos_rules.mjs';
import { posContextCases } from './fixtures/pos_context_cases.mjs';

const token = (word, kind = 2) => ({ word, tag: 1, kind, candidates: [1, 2] });
const rule = (opcode, text = '', arg = 0) => ({ opcode, from: 1, to: 2, text, arg });

test('上下文转换保留候选限制、固定词性，左侧更新立即参与后词判断', () => {
  const sample = posContextCases().at(-1), snapshot = structuredClone(sample);
  assert.deepEqual(applyNativePosContext(sample.tokens, sample.rules).map((t) => t.tag), Array(20).fill(2));
  assert.deepEqual(sample, snapshot);
  const tokens = [token('a', 3), { ...token('a', 1), candidates: [1] }, token('a', 1), token('a')];
  assert.deepEqual(applyNativePosContext(tokens, [rule(0x209, 'a')]).map((t) => t.tag), [1, 1, 2, 2]);
});

test('原词法空字符串行为及from通配，不使用JS默认字符串行为替代', () => {
  assert.equal(applyNativePosLexical([token('')], [rule(0x102, 'a')])[0].tag, 2);
  assert.equal(applyNativePosLexical([token('')], [rule(0x105, '')])[0].tag, 1);
  assert.equal(applyNativePosLexical([token('a')], [rule(0x105, '')])[0].tag, 2);
  const rules = [{ ...rule(0x101), from: 0 }, { ...rule(0x10f, 'a'), from: 2, to: 3 }];
  assert.equal(applyNativePosLexical([token('abc')], rules)[0].tag, 3);
  assert.equal(applyNativePosLexical([token('abc', 1)], rules)[0].tag, 1);
});

test('词性规则资源使用双零哨兵和有界UTF16偏移，并隔离输入缓冲区', () => {
  const bytes = Buffer.alloc(40);
  bytes.writeUInt16LE(0x209); bytes.writeUInt16LE(1, 2); bytes.writeUInt16LE(2, 4);
  bytes.writeUInt32LE(36, 8); bytes.write('a', 36, 'utf16le');
  const parsed = parseNativePosRules(bytes);
  assert.equal(parsed.lexical[0].text, 'a'); assert.equal(parsed.context.length, 0);
  bytes.fill(0); assert.equal(parsed.lexical[0].text, 'a');
  assert.throws(() => parseNativePosRules(Buffer.alloc(23)), /无效/u);
  bytes.writeUInt16LE(0x209); bytes.writeUInt32LE(2, 8);
  assert.throws(() => parseNativePosRules(bytes), /无效/u);
});

test('未知操作、越界组合和无界资源明确拒绝', () => {
  assert.throws(() => applyNativePosContext([token('a')], [rule(0x200)]), /无效/u);
  assert.throws(() => applyNativePosContext([token('a')], [rule(0x215, 'a', 2)]), /无效/u);
  assert.throws(() => applyNativePosLexical([token('a')], [rule(0x107)]), /无效/u);
  assert.throws(() => applyNativePosContext([token('a\0')], []), /无效/u);
  assert.throws(() => applyNativePosContext([token('a')], [{ ...rule(0x209), to: -1 }]), /无效/u);
});
