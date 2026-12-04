import test from 'node:test';
import assert from 'node:assert/strict';
import { flattenNativePolyphonyTokens } from '../native_polyphony_rnn.mjs';
test('原多音字RNN按语言展开、跳过kind3并保持词跨度', () => {
  const tokens = [{ text: '银行' }, { text: 'hello é', language: 0x409 }, { text: '，', kind: 3 }, { text: '😀a', language: 0x411 }];
  assert.deepEqual(flattenNativePolyphonyTokens(tokens), {
    symbols: ['银', '行', 'HELLO é', '\ud83d', '\ude00', 'A'],
    spans: [{ start: 0, count: 2 }, { start: 2, count: 1 }, { start: 3, count: 0 }, { start: 3, count: 3 }]
  });
  assert.equal(tokens[1].text, 'hello é');
  assert.deepEqual(flattenNativePolyphonyTokens([]), { symbols: [], spans: [] });
  assert.throws(() => flattenNativePolyphonyTokens([{ text: 'a\0b' }]));
  assert.throws(() => flattenNativePolyphonyTokens([{ text: '中', language: -1 }]));
});
