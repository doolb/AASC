import test from 'node:test';
import assert from 'node:assert/strict';
import { flattenNativePolyphonyTokens,parseNativePolyphonyThresholds } from '../native_polyphony_rnn.mjs';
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
test('单独读取RNN门槛仍严格校验头部、字符串和数值边界',()=>{
  const fixture=()=>{const bytes=Buffer.alloc(160);bytes.writeUInt32LE(32,0);bytes.writeUInt32LE(1,4);bytes.writeFloatLE(0.7,8);bytes.write('甲',16,'utf16le');return bytes;};
  const bytes=fixture(),result=parseNativePolyphonyThresholds(bytes);assert.equal(result.get('甲'),Math.fround(0.7));bytes.fill(0);assert.equal(result.size,1);
  for(const mutate of [b=>b.writeUInt32LE(256,0),b=>b.writeUInt32LE(256,4),b=>b.writeFloatLE(NaN,8),b=>b.writeFloatLE(0,8),b=>b.writeFloatLE(2,8),b=>b.writeUInt32LE(1,12),b=>b.writeUInt16LE(0,16)]){const b=fixture();mutate(b);assert.throws(()=>parseNativePolyphonyThresholds(b));}
});
