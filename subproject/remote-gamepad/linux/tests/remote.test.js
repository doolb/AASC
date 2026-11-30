'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { WebSocket } = require('ws');
const { createServer } = require('../server');
const { JpegFrames, validateDisplay, isSddmCandidate } = require('../x11');

test('JPEG 分片、连续帧和大小上限', () => {
  const frames = [];
  const parser = new JpegFrames(frame => frames.push(Buffer.from(frame)), 10);
  parser.push(Buffer.from([7, 0xff])); parser.push(Buffer.from([0xd8, 1, 0xff])); parser.push(Buffer.from([0xd9, 0xff, 0xd8, 2, 0xff, 0xd9]));
  assert.deepEqual(frames.map(frame => [...frame]), [[255, 216, 1, 255, 217], [255, 216, 2, 255, 217]]);
  assert.throws(() => parser.push(Buffer.from([255, 216, ...new Array(10).fill(2)])), /过大/);
  assert.equal(validateDisplay(':12.0'), ':12.0');
  assert.throws(() => validateDisplay(':0;touch /tmp/test'));
  assert.equal(isSddmCandidate('/var/run/sddm/xauth_Ab123'), true);
  assert.equal(isSddmCandidate('/var/run/sddm/../xauth_Ab123'), false);
  assert.equal(isSddmCandidate('/tmp/xauth_Ab123'), false);
});

test('登录、WebSocket 验证、显示器切换及输入清理', async t => {
  const calls = [];
  const backend = {
    validateDisplay,
    async displays() { return [':0', ':1']; },
    async monitors(display) { validateDisplay(display); return [{ name: 'HDMI1', x: display === ':0' ? 100 : 0, y: 20, width: 1000, height: 600 }]; },
    startInput(display, callbacks) {
      calls.push(`input:${display}`); setImmediate(callbacks.ready);
      return { send(event) { calls.push(event); }, async stop() { await new Promise(resolve => setTimeout(resolve, 30)); calls.push(`input-stop:${display}`); } };
    },
    startCapture(display, monitor, encoder, quality, fps, callbacks) {
      calls.push(`capture:${display}:${encoder}`); setTimeout(() => callbacks.frame(Buffer.from([255, 216, 255, 217])), 10);
      return { async stop() { calls.push(`capture-stop:${display}`); } };
    }
  };
  const server = createServer({ token: 'a-strong-testing-token', backend });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => server.shutdown());
  const port = server.address().port, base = `http://127.0.0.1:${port}`;
  assert.equal((await fetch(`${base}/api/displays`)).status, 401);
  const wrongOrigin = await fetch(`${base}/api/login`, { method: 'POST', headers: { Origin: 'http://evil.invalid', 'Content-Type': 'application/json' }, body: JSON.stringify({ token: 'a-strong-testing-token' }) });
  assert.equal(wrongOrigin.status, 403);
  const bad = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: 'wrong' }) });
  assert.equal(bad.status, 401);
  const login = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: 'a-strong-testing-token' }) });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  assert.deepEqual((await (await fetch(`${base}/api/displays`, { headers: { Cookie: cookie } })).json()).displays, [':0', ':1']);
  const rejected = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  await new Promise(resolve => rejected.on('error', resolve));
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { Cookie: cookie, Origin: base } });
  t.after(() => ws.terminate());
  const messages = [];
  ws.on('message', (data, binary) => messages.push(binary ? Buffer.from(data) : JSON.parse(data)));
  await once(ws, 'open');
  ws.send(JSON.stringify({ type: 'start', display: ':0', monitor: 'HDMI1', encoder: 'gpu', quality: 80, fps: 10 }));
  await waitUntil(() => messages.some(message => message.type === 'input-ready') && messages.some(Buffer.isBuffer));
  ws.send(JSON.stringify({ type: 'move', x: 0.5, y: 0.5 }));
  ws.send(JSON.stringify({ type: 'key', code: 'KeyA', down: true }));
  await waitUntil(() => calls.some(value => value.type === 'key'));
  assert.deepEqual(calls.find(value => value.type === 'move'), { type: 'move', x: 600, y: 320 });
  ws.send(JSON.stringify({ type: 'start', display: ':1', monitor: 'HDMI1', encoder: 'cpu', quality: 75, fps: 10 }));
  await waitUntil(() => calls.includes('input::1'));
  assert.ok(calls.indexOf('input-stop::0') < calls.indexOf('input::1'), '旧输入必须先释放');
  ws.close(); await once(ws, 'close');
  await waitUntil(() => calls.includes('input-stop::1'));
});

async function waitUntil(predicate) {
  for (let i = 0; i < 150; i++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 20)); }
  throw new Error('测试等待超时');
}
