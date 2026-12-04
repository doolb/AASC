import test from 'node:test';
import assert from 'node:assert/strict';
import { isNativeNeEastAsian, isNativeNePunctuation, nativeNeBoundaryPair, nativeNeBoundary } from '../native_ne_boundary.mjs';

test('原特殊识别器按UTF16单元区分汉字、字母和控制字符', () => {
  assert.equal(isNativeNeEastAsian('中'.charCodeAt(0)), true);
  assert.equal(isNativeNePunctuation(','.charCodeAt(0)), true);
  assert.equal(nativeNeBoundaryPair(0x61, 0x62), false);
  assert.equal(nativeNeBoundaryPair(0x61, 0x200d), true);
  assert.equal(nativeNeBoundary('中😀文', 1, 'start'), true);
  assert.equal(nativeNeBoundary('a😀b', 1, 'start'), false);
  assert.equal(nativeNeBoundary('a😀b', 3, 'end'), false);
  assert.equal(nativeNeBoundary('😀', 0, 'start'), true);
  assert.equal(nativeNeBoundary('😀', 0, 'end'), false);
  assert.equal(nativeNeBoundary('😀', 2, 'end'), true);
  assert.equal(nativeNeBoundary('😀', 2, 'start'), false);
  assert.throws(() => nativeNeBoundary('a', 2, 'start'));
});
