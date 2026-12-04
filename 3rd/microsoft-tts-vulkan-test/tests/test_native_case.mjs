import test from 'node:test';
import assert from 'node:assert/strict';
import { nativeCaseInsensitiveText } from '../native_case.mjs';
test('原词对象大写保持长度、重音字符、希腊单字大写和原Unicode版本边界', () => {
  assert.equal(nativeCaseInsensitiveText('Hello café àéü ß ﬃ ᾀ ᾳ'), 'HELLO CAFÉ ÀÉÜ ß ﬃ ᾈ ᾼ');
  assert.equal(nativeCaseInsensitiveText('\u10d0\u0264\ua7d1'), '\u10d0\u0264\ua7d1');
  assert.equal(nativeCaseInsensitiveText('𐐨😀\ud800\udc00'), '𐐨😀\ud800\udc00');
  assert.equal(nativeCaseInsensitiveText(''), '');
  assert.throws(() => nativeCaseInsensitiveText('a\0b'));
  assert.throws(() => nativeCaseInsensitiveText('a'.repeat(65537)));
});
