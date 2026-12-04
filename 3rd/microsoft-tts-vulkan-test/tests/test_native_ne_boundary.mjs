import test from 'node:test';
import assert from 'node:assert/strict';
import { isNativeNeEastAsian, isNativeNePunctuation, nativeNeBoundaryPair, nativeNeBoundary, advanceNativeNePosition } from '../native_ne_boundary.mjs';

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

test('原零消费推进跨高代理项、按词界扫描并跳过ASCII空格', () => {
  assert.equal(advanceNativeNePosition('😀12', 0), 2);
  assert.equal(advanceNativeNePosition('abc😀12', 0), 7);
  assert.equal(advanceNativeNePosition('a  汉', 0), 3);
  assert.equal(advanceNativeNePosition('   汉', 0), 3);
  assert.equal(advanceNativeNePosition('\ud800x', 0), 2);
  assert.equal(advanceNativeNePosition('a'.repeat(65534) + '\ud800', 65534), 0);
  assert.throws(() => advanceNativeNePosition('', 0));
  assert.throws(() => advanceNativeNePosition('a', 1));
});
