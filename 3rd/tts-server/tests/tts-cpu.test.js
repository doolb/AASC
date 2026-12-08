const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const test = require('node:test');
const { createCpuService } = require('../tts-cpu');

const phoneTable = new Map(['-bos-', '~', '-', 'br0', 'br1', 'br3', 'br4', 'ni', 'i_l', 'i_h', 'h', 'aa_l', 'o_l', 'punc!'].map((name, id) => [name, id]));
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate) {
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await pause(15);
  }
  throw new Error('测试等待超时');
}

async function setup(t, options = {}) {
  const children = [];
  const modes = options.modes || [];
  const service = await createCpuService({
    port: 0, phoneTable, requestTimeoutMs: 2000, ...options,
    spawnProcess: (file, args, spawnOptions) => {
      const child = spawn(process.execPath, [path.join(__dirname, 'fixtures/cpu-worker.cjs'), modes[children.length] || 'ok'], spawnOptions);
      children.push(child);
      return child;
    }
  });
  const address = await service.start();
  const base = `http://127.0.0.1:${address.port}`;
  t.after(async () => {
    await service.close();
    assert.ok(children.every((child) => child.exitCode !== null || child.signalCode !== null));
  });
  const ready = () => waitFor(() => service.pool.status().ready);
  const post = (body = { text: '你好' }, signal) => fetch(`${base}/api/tts`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal
  });
  return { service, base, children, ready, post };
}

test('兼容接口、实验状态、并发 FIFO 和独立响应', async (t) => {
  const { base, service, ready, post } = await setup(t);
  await ready();
  const status = await (await fetch(`${base}/api/tts/status`)).json();
  assert.equal(status.engine, 'cpu'); assert.equal(status.experimental, false);
  assert.deepEqual(await (await fetch(`${base}/api/voices`)).json(), { success: true, data: ['Microsoft Xiaoxiao'] });
  const responses = await Promise.all(Array.from({ length: 6 }, () => post()));
  const markers = [];
  for (const response of responses) {
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'audio/wav');
    markers.push(Buffer.from(await response.arrayBuffer()).readInt16LE(44));
  }
  assert.deepEqual(markers, [1, 2, 3, 4, 5, 6]);
  assert.equal(service.pool.status().queueLength, 0);
});

test('未就绪的 worker 不报告健康，初始化超时可关闭', async (t) => {
  const { base, service } = await setup(t, { modes: ['no-ready'], requestTimeoutMs: 150 });
  assert.equal((await fetch(`${base}/api/tts/status`)).status, 503);
  await service.close();
});

test('输入类型、音色、语速、不支持字符、超长请求和坏 JSON 明确失败', async (t) => {
  const { base, ready, post } = await setup(t);
  await ready();
  for (const [body, code] of [[{}, 400], [{ text: 3 }, 400], [{ text: '你好', ssml: '<speak>你好</speak>' }, 400],
    [{ text: null, ssml: '<speak>你好</speak>' }, 400], [{ ssml: 3 }, 400], [{ ssml: '' }, 400],
    [{ ssml: '<speak>你好' }, 422], [{ ssml: '<speak><break time="bad"/>你好</speak>' }, 422],
    [{ text: '你好', voice: 'other' }, 422],
    [{ text: '你好', speed: false }, 400], [{ text: '你好', speed: 11 }, 400],
    [{ text: '你好', speed: 0.5 }, 400], [{ text: '<speak>你好</speak>' }, 422], [{ text: '你'.repeat(513) }, 422]]) {
    const response = await post(body); assert.equal(response.status, code); assert.equal((await response.json()).success, false);
  }
  const bad = await fetch(`${base}/api/tts`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' });
  assert.equal(bad.status, 400);
  const huge = await post({ text: '你'.repeat(20000) }); assert.equal(huge.status, 413);
});

test('显式 SSML 经真实前处理线程返回 WAV，非法请求后继续处理 plain', async (t) => {
  const models = path.resolve(__dirname, '../models/extracted');
  if (!fs.existsSync(path.join(models, 'phones.txt'))) { t.skip('本地模型未安装'); return; }
  const frontend = await import('../../microsoft-tts-vulkan-test/text_frontend.mjs');
  const localTable = frontend.loadPhoneTable(models);
  t.after(() => frontend.closePhoneTable(localTable));
  const { service, ready, post } = await setup(t, { phoneTable: localTable });
  const requests = [];
  for (const worker of service.pool.workers) {
    const write = worker.child.stdin.write.bind(worker.child.stdin);
    worker.child.stdin.write = (line, ...args) => { requests.push(JSON.parse(line)); return write(line, ...args); };
  }
  await ready();
  const response = await post({ ssml: '<speak><p>你好<break time="300ms"/>世界。</p><p><say-as interpret-as="characters">ABC</say-as></p></speak>' });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'audio/wav');
  assert.equal(Buffer.from(await response.arrayBuffer()).toString('ascii', 0, 4), 'RIFF');
  assert.deepEqual(requests[0].silences.map(events => events.map(event => event.durationMs)), [[300], []]);
  assert.deepEqual(requests[0].segmentRates, [1, 1]);
  const rated = await post({ ssml: '<speak><prosody rate="+20%">你好</prosody></speak>', speed: 2 });
  assert.equal(rated.status, 200);
  await rated.arrayBuffer();
  assert.deepEqual(requests[1].segmentRates, [1.2]);
  assert.equal(requests[1].speed, 2);
  for (const ssml of ['<speak>你好', '<speak><unknown>你好</unknown></speak>', '<speak><prosody rate="bad">你好</prosody></speak>']) {
    const bad = await post({ ssml }); assert.equal(bad.status, 422); assert.equal((await bad.json()).success, false);
  }
  assert.equal((await post({ text: '<speak>你好</speak>' })).status, 422);
  assert.equal((await post({ text: '你好' })).status, 200);
  assert.equal(Object.hasOwn(requests.at(-1), 'silences'), false);
  assert.equal(Object.hasOwn(requests.at(-1), 'segmentRates'), false);
});

test('队列满和排队超时有界返回，停止释放活动请求', async (t) => {
  const { service, ready, post } = await setup(t, { modes: ['hang'], maxQueueLength: 1, queueTimeoutMs: 150 });
  await ready();
  const active = post();
  await waitFor(() => service.pool.workers[0].active);
  const queued = post();
  await waitFor(() => service.pool.status().queueLength === 1);
  assert.equal((await post()).status, 503);
  assert.equal((await queued).status, 503);
  assert.equal(service.pool.status().queueLength, 0);
  await service.close();
  assert.equal((await active).status, 503);
});

test('排队断连移除，活动断连回收 worker 后继续服务', async (t) => {
  const { service, ready, post, children } = await setup(t, { modes: ['hang'] });
  await ready();
  const running = new AbortController();
  const first = post(undefined, running.signal).catch(() => null);
  await waitFor(() => service.pool.workers[0].active);
  const controller = new AbortController();
  const queued = post(undefined, controller.signal).catch(() => null);
  await waitFor(() => service.pool.status().queueLength === 1);
  controller.abort(); await queued;
  await waitFor(() => service.pool.status().queueLength === 0);
  running.abort(); await first;
  await waitFor(() => children.length >= 2 && service.pool.status().ready);
  assert.equal((await post()).status, 200);
});

for (const mode of ['crash', 'bad-id', 'hang']) {
  test(`${mode} 故障失败当前请求并恢复池`, async (t) => {
    const { service, ready, post, children } = await setup(t, { modes: [mode], requestTimeoutMs: 500 });
    await ready();
    assert.equal((await post()).status, mode === 'hang' ? 504 : 503);
    await waitFor(() => children.length >= 2 && service.pool.status().ready);
    assert.equal((await post()).status, 200);
  });
}

test('重复创建、启动与停止没有残留子进程', async (t) => {
  for (let index = 0; index < 3; index += 1) {
    const { service, ready, post } = await setup(t);
    await ready(); await service.start();
    assert.equal((await post()).status, 200);
    await service.close();
  }
});

test('CLI 缺少授权立即失败，启动错误不泄露运行参数', () => {
  const secret = 'Key:synthetic-test-secret-never-log';
  for (const license of ['', secret]) {
    const result = spawnSync(process.execPath, [path.resolve(__dirname, '../tts-cpu.js')], {
      encoding: 'utf8', timeout: 4000,
      env: { ...process.env, AASC_TTS_MODEL_LICENSE: license, TTS_CPU_NATIVE_WORKER: '', TTS_CPU_MODEL_DIR: '/missing-test-model-dir' }
    });
    assert.equal(result.status, 1);
    assert.ok(!`${result.stdout}${result.stderr}`.includes(secret));
    assert.match(result.stderr, /CPU TTS 服务启动失败/u);
  }
});

test('SSML 合成计划经 HTTP 处理器和 worker 写入完整透传，plain 省略可选字段', async (t) => {
  const models = path.resolve(__dirname, '../models/extracted');
  if (!fs.existsSync(path.join(models, 'phones.txt'))) { t.skip('本地模型未安装'); return; }
  const { EventEmitter } = require('node:events');
  const express = require('express');
  const frontend = await import('../../microsoft-tts-vulkan-test/text_frontend.mjs');
  const table = frontend.loadPhoneTable(models);
  let application;
  // 直接执行真实路由和协议写入；本用例不依赖本机端口监听权限。
  t.mock.method(express.application, 'listen', function (port, host, ready) {
    application = this;
    const server = new EventEmitter();
    server.address = () => ({ port: 0 });
    server.close = (done) => done();
    queueMicrotask(ready);
    return server;
  });
  const service = await createCpuService({ phoneTable: table });
  for (const worker of service.pool.workers) worker.start = () => {};
  try {
    await service.start();
    const handler = application._router.stack.find(layer => layer.route?.path === '/api/tts').route.stack[0].handle;
    const plans = [];
    service.pool.enqueue = (res, chunks, speed, audioOptions) => plans.push({ chunks, speed, audioOptions });
    const response = () => Object.assign(new EventEmitter(), { destroyed: false });
    await handler({ body: { ssml: '<speak><prosody rate="+20%">你好<break time="300ms"/>世界</prosody></speak>', speed: 2 } }, response());
    assert.deepEqual(plans[0].audioOptions.segmentRates, [1.2]);
    assert.equal(plans[0].audioOptions.silences[0][0].durationMs, 300);
    await handler({ body: { text: '你好' } }, response());
    assert.deepEqual(plans[1].audioOptions, {});
    const worker = service.pool.workers[0], sent = [];
    worker.child = { stdin: { write: line => sent.push(JSON.parse(line)) } };
    try {
      for (const [index, plan] of plans.entries()) {
        worker.run({ id: String(index), ...plan, res: response() });
        clearTimeout(worker.requestTimer);
      }
      assert.deepEqual(sent[0].segmentRates, [1.2]);
      assert.deepEqual(sent[0].silences, plans[0].audioOptions.silences);
      assert.equal(sent[0].speed, 2);
      assert.equal(Object.hasOwn(sent[1], 'segmentRates'), false);
      assert.equal(Object.hasOwn(sent[1], 'silences'), false);
    } finally { clearTimeout(worker.requestTimer); worker.child = null; worker.active = null; }
  } finally { await service.close(); await frontend.closePhoneTable(table); }
});
