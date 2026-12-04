import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateNativePostWords } from '../native_post_validation.mjs';
import { POST_VALIDATION_CASES } from '../post_validation_samples.mjs';
import { readPostValidationReference } from '../post_validation_reference.mjs';

const word = (text, start, extra = {}) => ({ text, start, sourceLength: text.length, kind: 0, tag: 65535, hasAttribute: false, ...extra });
test('词对象检查保持标记、属性、大小写及 UTF16 连续性', () => {
  const good = [word('甲', 100), word('😀', 101)];
  assert.equal(validateNativePostWords('甲,乙', good, 85), 0);
  assert.equal(validateNativePostWords('甲,乙', [word('ABC', 100), word('甲', 103)], 85), 1);
  assert.equal(validateNativePostWords('甲,乙', [word('A1', 100), word('甲', 102)], 85), 0);
  assert.equal(validateNativePostWords('甲,乙', [word('甲', 100, { kind: 1 }), good[1]], 85), 1);
  assert.equal(validateNativePostWords('甲,乙', [good[0], word('甲', 101, { tag: 85 })], 85), 1);
  assert.equal(validateNativePostWords('甲,乙', [good[0], word('甲', 101, { hasAttribute: true })], 85), 1);
  assert.equal(validateNativePostWords('甲,乙', [good[0], word('甲', 102)], 85), 1);
  assert.equal(validateNativePostWords('甲,乙', [word('甲', 0xffffffff), word('乙', 0)], 85), 0);
  assert.throws(() => validateNativePostWords('甲,乙,丙', good, 85), /未覆盖/u);
  assert.throws(() => validateNativePostWords('甲,乙', [word('', 0), good[1]], 85), /无效/u);
  assert.throws(() => validateNativePostWords('甲,乙', good, -1), /无效/u);
});

test('词对象参考清单校验顺序、状态及截断', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tts-post-validation-test-'));
  try {
    const manifest = path.join(directory, 'capture-complete.json'), file = path.join(directory, 'post-validation-reference.txt');
    const writeManifest = (trace) => fs.writeFileSync(manifest, JSON.stringify({ postValidationTrace: trace }));
    const text = Array.from({ length: POST_VALIDATION_CASES }, (_, index) => `${index} ${index % 2}\n`).join('');
    writeManifest({ calls: POST_VALIDATION_CASES, saved: POST_VALIDATION_CASES, failed: 0 });
    fs.writeFileSync(file, text);
    assert.equal(readPostValidationReference(directory).length, POST_VALIDATION_CASES);
    for (const bad of [text.slice(0, -1), text.replace('0 0\n', '1 0\n'), text.replace('0 0\n', '0 2\n')]) {
      fs.writeFileSync(file, bad); assert.throws(() => readPostValidationReference(directory), /无效/u);
    }
    fs.writeFileSync(file, text); writeManifest({ calls: POST_VALIDATION_CASES, saved: POST_VALIDATION_CASES - 1, failed: 1 });
    assert.throws(() => readPostValidationReference(directory), /无效/u);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});
