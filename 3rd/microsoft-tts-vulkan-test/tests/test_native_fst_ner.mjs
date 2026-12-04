import test from 'node:test';
import assert from 'node:assert/strict';
import { parseNativeFstHeader } from '../native_fst_ner.mjs';

function header() {
  const bytes = Buffer.alloc(40);
  bytes.writeUInt32BE(0x00118788, 0); bytes[4] = 0x15; bytes[6] = 20;
  bytes.writeUInt32BE(1, 7); bytes.writeUInt16BE(20, 11); bytes.writeUIntBE(1, 13, 3);
  bytes[16] = 1; bytes.writeUInt32BE(24, 20);
  return bytes;
}

test('FST头按大端读取网络索引及原派生类型', () => {
  assert.deepEqual(parseNativeFstHeader(header()), { signature: 0x00118788, compression: 0x15, version: 0,
    extensionEnd: 20, metadata: 1, headerEnd: 20, networkCount: 1, flag: 1, mode: 0, reserved: 0,
    resourceType: 0, offsets: [24] });
  const bytes = header(); bytes[4] = 0x13; bytes[16] = 2;
  assert.equal(parseNativeFstHeader(bytes).resourceType, 1);
});

test('FST头拒绝截断、错误格式、越界及重叠网络索引', () => {
  const base = header();
  for (let length = 0; length < 24; length++) assert.throws(() => parseNativeFstHeader(base.subarray(0, length)));
  for (const edit of [(b) => { b[0] = 1; }, (b) => { b[4] = 0; }, (b) => { b[6] = 19; },
    (b) => { b.writeUInt16BE(19, 11); }, (b) => { b[16] = 4; }, (b) => { b.writeUIntBE(0, 13, 3); },
    (b) => { b.writeUInt32BE(23, 20); }, (b) => { b.writeUInt32BE(40, 20); }]) {
    const bytes = Buffer.from(base); edit(bytes); assert.throws(() => parseNativeFstHeader(bytes));
  }
  const bytes = header(); bytes.writeUIntBE(2, 13, 3); bytes.writeUInt32BE(28, 20); bytes.writeUInt32BE(28, 24);
  assert.throws(() => parseNativeFstHeader(bytes));
});
