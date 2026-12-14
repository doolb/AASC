'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { remux } = require('../src/apps/web-mediacenter/ui/public/js/display-webp-vp8');

const fixture = fs.readFileSync(path.join(__dirname, 'fixtures/animated-vp8-full.webp'));
const arrayBuffer = bytes => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);

test('全画布有损 WebP 原样封装 VP8 帧并保留时间信息', async () => {
  const result = remux(arrayBuffer(fixture));
  assert.equal(result.width, 32);
  assert.equal(result.height, 24);
  assert.equal(result.frameCount, 2);
  assert.equal(result.duration, 400);
  const webm = Buffer.from(await result.blob.arrayBuffer());
  assert.equal(webm.subarray(0, 4).toString('hex'), '1a45dfa3');
  let frames = 0;
  for (let pos = 12; pos + 8 <= fixture.length;) {
    const size = fixture.readUInt32LE(pos + 4), start = pos + 8;
    if (fixture.toString('ascii', pos, pos + 4) === 'ANMF') {
      const vp8 = start + 16, length = fixture.readUInt32LE(vp8 + 4);
      assert.notEqual(webm.indexOf(fixture.subarray(vp8 + 8, vp8 + 8 + length)), -1);
      frames++;
    }
    pos = start + size + (size & 1);
  }
  assert.equal(frames, 2);
});

test('拒绝局部帧、透明或无损帧及损坏文件', () => {
  const firstFrame = fixture.indexOf('ANMF');
  const partial = Buffer.from(fixture); partial[firstFrame + 8] = 1;
  assert.equal(remux(arrayBuffer(partial)), null);
  const alpha = Buffer.from(fixture); alpha.write('ALPH', firstFrame + 24, 'ascii');
  assert.equal(remux(arrayBuffer(alpha)), null);
  const lossless = Buffer.from(fixture); lossless.write('VP8L', firstFrame + 24, 'ascii');
  assert.equal(remux(arrayBuffer(lossless)), null);
  assert.equal(remux(arrayBuffer(fixture.subarray(0, fixture.length - 1))), null);
});
