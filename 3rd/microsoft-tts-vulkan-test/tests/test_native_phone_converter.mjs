import test from 'node:test';
import assert from 'node:assert/strict';
import { parseNativePhoneConverter } from '../native_phone_converter.mjs';
function resource() {
  const bytes = Buffer.alloc(8 + 3 * 52); bytes.writeUInt32LE(52); bytes.writeUInt32LE(3, 4);
  ['A', 'b', 'Z'.repeat(20)].forEach((name, index) => { const at = 8 + index * 52; bytes.writeUInt16LE(index + 1, at); bytes.write(name, at + 2, 'utf16le'); });
  return bytes;
}
test('原音素转换使用CRT空白和ASCII无关大小写，容量边界先验证后截断', () => {
  const converter = parseNativePhoneConverter(resource());
  assert.deepEqual(converter.convert(' a\u0085B\u2000'), { status: 0, ids: [1, 2], truncated: false });
  assert.deepEqual(converter.convert('a b', 2), { status: 0, ids: [1], truncated: true });
  assert.deepEqual(converter.convert('a invalid', 2), { status: 0x80048016, ids: [1], truncated: false });
  assert.deepEqual(converter.convert('a', 1), { status: 0, ids: [], truncated: true });
  assert.deepEqual(converter.convert('  '), { status: 0, ids: [], truncated: false });
  assert.equal(converter.lookup('z'.repeat(20)), 3);
  assert.equal(converter.convert('z'.repeat(20)).status, 0x80048016);
  assert.equal(converter.convert('\ufeffa').status, 0x80048016);
  assert.throws(() => converter.convert('a', 0));
  assert.throws(() => converter.convert('a\0b'));
});
test('原音素记录保持排序、资源副本和名称边界', () => {
  const bytes = resource(), converter = parseNativePhoneConverter(bytes); bytes.fill(0);
  assert.equal(converter.lookup('a'), 1);
  const unsorted = resource(); unsorted.write('z', 10, 'utf16le');
  assert.throws(() => parseNativePhoneConverter(unsorted));
});
