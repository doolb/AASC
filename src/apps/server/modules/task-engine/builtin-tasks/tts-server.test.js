const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const test = require('node:test');

const task = require('./tts-server');
const registry = require('./registry');

function createFakeChild() {
  const child = new EventEmitter();
  child.killed = false;
  child.kill = () => {
    child.killed = true;
    queueMicrotask(() => child.emit('exit', 0, 'SIGTERM'));
    return true;
  };
  return child;
}

test('tts.server 注册为唯一的 server service 内置任务', () => {
  const registered = registry.getTask('tts.server');

  assert.equal(registered, task);
  assert.equal(registered.id, 'tts.server');
  assert.equal(registered.target, 'server');
  assert.equal(registered.mode, 'service');
  assert.deepEqual(
    registered.params.map((item) => item.name),
    ['engine', 'port']
  );
});

test('Wine 实例启动本机 HTTP 服务并更新通用 TTS URL，停止时恢复 URL', async () => {
  const child = createFakeChild();
  const spawnCalls = [];
  const urls = [];
  const readyUrls = [];
  const runtime = await task.run({
    params: { engine: 'wine', port: 3211 },
    projectRoot: '/project',
    ttsServerSpawn: (file, args, options) => {
      spawnCalls.push({ file, args, options });
      return child;
    },
    ttsServerCheckReady: async (url) => {
      readyUrls.push(url);
      return true;
    },
    getTtsServiceUrl: () => 'http://old.example/api/tts',
    setTtsServiceUrl: (url) => urls.push(url)
  });

  assert.equal(runtime.type, 'service');
  assert.equal(spawnCalls.length, 1);
  assert.equal(spawnCalls[0].file, process.execPath);
  assert.deepEqual(spawnCalls[0].args, ['/project/3rd/tts-server/tts-wine.js']);
  assert.equal(spawnCalls[0].options.cwd, '/project/3rd/tts-server');
  assert.equal(spawnCalls[0].options.env.PORT, '3211');
  assert.equal(spawnCalls[0].options.env.WINEPREFIX, '/project/3rd/tts-server/wine/runtime/prefix');
  assert.equal(readyUrls[0], 'http://127.0.0.1:3211/api/tts/status');
  assert.equal(urls[0], 'http://127.0.0.1:3211/api/tts');

  await runtime.stop();
  assert.equal(child.killed, true);
  assert.equal(urls.at(-1), 'http://old.example/api/tts');
});

test('Linux 实例使用共享模型目录，服务启动失败时终止子进程', async () => {
  const child = createFakeChild();
  const spawnCalls = [];

  await assert.rejects(
    task.run({
      params: { engine: 'linux', port: 3212 },
      projectRoot: '/project',
      ttsServerSpawn: (file, args, options) => {
        spawnCalls.push({ file, args, options });
        return child;
      },
      ttsServerCheckReady: async () => false,
      ttsServerStartTimeoutMs: 10,
      ttsServerPollIntervalMs: 1
    }),
    /TTS 服务启动超时/
  );

  assert.equal(spawnCalls[0].args[0], '/project/3rd/tts-server/tts-linux.js');
  assert.equal(spawnCalls[0].options.env.PORT, '3212');
  assert.equal(spawnCalls[0].options.env.TTS_LINUX_BIN, '/project/3rd/tts-server/linux/bin/tts_linux');
  assert.equal(spawnCalls[0].options.env.TTS_LINUX_MODEL_DIR, '/project/3rd/tts-server/models/extracted');
  assert.equal(spawnCalls[0].options.env.TTS_LINUX_SDK_DIR, '/project/3rd/tts-server/linux/lib');
  assert.equal(child.killed, true);
});

test('拒绝不支持的引擎和实例端口', async () => {
  await assert.rejects(
    task.run({ params: { engine: 'balcon', port: 3213 } }),
    /engine 必须是 wine、linux 或 cpu/
  );
  await assert.rejects(
    task.run({ params: { engine: 'wine', port: 80 } }),
    /port 必须是 1024 到 65535 的整数/
  );
});

test('CPU 为默认引擎并启动独立入口，Wine 保留回退能力', async () => {
  const config = task.resolveRuntimeConfig({ engine: 'cpu', port: 3214 }, '/project');
  assert.equal(config.entryPath, '/project/3rd/tts-server/tts-cpu.js');
  assert.deepEqual(config.environment, { PORT: '3214', TTS_CPU_MODEL_DIR: '/project/3rd/tts-server/models/extracted' });
  assert.equal(task.resolveRuntimeConfig({}, '/project').engine, 'cpu');
  assert.equal(task.resolveRuntimeConfig({ engine: 'wine' }, '/project').engine, 'wine');
  const child = createFakeChild();
  const urls = [];
  const runtime = await task.run({
    params: { engine: 'cpu', port: 3214 }, projectRoot: '/project',
    ttsServerSpawn: () => child,
    ttsServerCheckReady: async (url, timeout, engine) => { assert.equal(engine, 'cpu'); return true; },
    getTtsServiceUrl: () => 'original', setTtsServiceUrl: (url) => urls.push(url)
  });
  assert.equal(urls[0], config.serviceUrl);
  await runtime.stop(); assert.equal(urls.at(-1), 'original');
});

test('CPU 就绪检查拒绝冷启动、旧 Wine 服务和无效状态', async (t) => {
  const http = require('node:http');
  let body = {};
  const server = http.createServer((req, res) => res.end(JSON.stringify(body)));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/api/tts/status`;
  for (const status of [{}, { engine: 'wine', ready: true }, { engine: 'cpu', ready: false }]) {
    body = status; assert.equal(await task.checkHttpReady(url, 1000, 'cpu'), false);
  }
  body = { engine: 'cpu', ready: true };
  assert.equal(await task.checkHttpReady(url, 1000, 'cpu'), true);
  assert.equal(await task.checkHttpReady(url, 1000, 'cpu', 'new-instance'), false);
  body.instanceId = 'new-instance';
  assert.equal(await task.checkHttpReady(url, 1000, 'cpu', 'new-instance'), true);
});
