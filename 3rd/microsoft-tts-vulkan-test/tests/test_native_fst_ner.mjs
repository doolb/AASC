import test from 'node:test';
import assert from 'node:assert/strict';
import { parseNativeFstHeader, readNativeFstInteger, readNativeFstSymbols } from '../native_fst_ner.mjs';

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

test('FST变长整数保留符号、32位环绕和游标，并拒绝未终止或越界', () => {
  assert.deepEqual(readNativeFstInteger(Buffer.from([99, 0x81, 0x01]), 1), { value: 129, next: 3 });
  assert.deepEqual(readNativeFstInteger(Buffer.from([0xc1, 0x01])), { value: -129, next: 2 });
  assert.equal(readNativeFstInteger(Buffer.from([0xff, 0xff, 0xff, 0xff, 0x7f])).value, 1);
  assert.equal(readNativeFstInteger(Buffer.from([0x40])).value, 0);
  for (const bytes of [Buffer.alloc(0), Buffer.from([0x80]), Buffer.from([0x80, 0x80, 0x80, 0x80, 0x80, 0])]) {
    assert.throws(() => readNativeFstInteger(bytes));
  }
  assert.throws(() => readNativeFstInteger(Buffer.from([0]), -1));
});

test('FST字符串区分位置修正、符号编码及逻辑位置', () => {
  assert.deepEqual(readNativeFstSymbols(Buffer.from([1, 1]), 0), { codes: [0], next: 2, position: 2 });
  assert.deepEqual(readNativeFstSymbols(Buffer.from([1, 0x12, 0x34]), 0, { compression: 0x13, positionDependent: false }),
    { codes: [0x1234], next: 3, position: 3 });
  assert.deepEqual(readNativeFstSymbols(Buffer.from([0x7f, 1]), 0, { position: 64 }),
    { codes: [66], next: 2, position: 66 });
  for (const bytes of [Buffer.from([0x80]), Buffer.from([1]), Buffer.from([1, 0x12])])
    assert.throws(() => readNativeFstSymbols(bytes, 0, { compression: 0x13, positionDependent: false }));
  assert.throws(() => readNativeFstSymbols(Buffer.from([1, 0]), 0, { maximumLength: 0, positionDependent: false }));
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
