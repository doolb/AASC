/** 原生协议、边界与启动选择回归：仅使用管道，不监听网络端口。 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const readline = require('node:readline');
const test = require('node:test');
const { createCpuService, runtimeOptions, nativeReady } = require('../tts-cpu');

const pureDir = path.resolve(__dirname, '../models/pure-cpp');
const pureBinary = path.join(pureDir, 'aasc_tts_worker');
const pureReady = fs.existsSync(pureBinary) && fs.existsSync(path.join(pureDir, 'manifest.json'));
const bundleDir = pureReady ? pureDir : path.resolve(__dirname, '../models/onnx-cpu');
const binary = pureReady ? pureBinary : path.join(bundleDir, 'native_cpu_worker');
const available = pureReady || (fs.existsSync(binary) && fs.existsSync(path.join(bundleDir, 'bundle.json')));
const env = { ...process.env, TTS_CPU_BUNDLE_DIR: bundleDir };
delete env.AASC_TTS_MODEL_LICENSE;
// 独立 CLI 不应继承 Node test runner 的序列化通道，否则 stderr 会被测试协议接管。
for (const name of ['NODE_TEST_CONTEXT', 'NODE_CHANNEL_FD', 'NODE_CHANNEL_SERIALIZATION_MODE']) delete env[name];
const valid = { id: '边界😀', chunks: [[0, 1, 2, 3]], speed: 0 };

function execute(input, changes = {}) {
  return spawnSync(binary, [], { input, encoding: 'utf8', timeout: 30000,
    maxBuffer: 24 * 1024 * 1024, env: { ...env, ...changes } });
}

test('runtimeOptions 默认原生目录、显式禁用与 Python 回退', () => {
  const defaults = runtimeOptions({});
  assert.equal(defaults.bundleDir, bundleDir);
  assert.equal(defaults.nativeWorker, binary);
  assert.equal(runtimeOptions({ TTS_CPU_NATIVE_WORKER: '' }).nativeWorker, '');
  assert.equal(nativeReady({ ...defaults, nativeWorker: '' }), false);
  assert.equal(nativeReady({ ...defaults, forcePython: true }), false);
  assert.equal(nativeReady({ ...defaults, bundleDir: '/missing-native-bundle' }), false);
  const custom = runtimeOptions({ TTS_CPU_BUNDLE_DIR: '/tmp/native-bundle', TTS_CPU_NATIVE_WORKER: '/tmp/worker', TTS_CPU_WIN_SATURATE: 'off' });
  assert.equal(custom.bundleDir, '/tmp/native-bundle');
  assert.equal(custom.nativeWorker, '/tmp/worker');
  assert.equal(custom.winSaturate, false);
});

test('原生初始化失败仅返回脱敏 fatal', { skip: !available }, () => {
  const result = execute('', { TTS_CPU_BUNDLE_DIR: '/missing-native-bundle' });
  assert.equal(result.status, 1);
  assert.deepEqual(JSON.parse(result.stdout), { type: 'fatal', error: 'CPU 初始化失败，请检查预解密模型包与运行依赖' });
});

test('原生无授权常驻、重复请求隔离、SSML 静音、WAV 格式和变速', { skip: !available, timeout: 60000 }, async () => {
  const child = spawn(binary, [], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  child.stderr.resume();
  const closed = once(child, 'close');
  const lines = readline.createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  try {
    assert.deepEqual(JSON.parse((await lines.next()).value), { type: 'ready' });
    const run = async (request) => {
      child.stdin.write(`${JSON.stringify(request)}\n`);
      const response = JSON.parse((await lines.next()).value);
      assert.equal(response.id, request.id);
      assert.equal(response.error, undefined);
      const wav = Buffer.from(response.audio, 'base64');
      assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
      assert.equal(wav.readUInt32LE(4) + 8, wav.length);
      assert.equal(wav.toString('ascii', 8, 16), 'WAVEfmt ');
      assert.equal(wav.readUInt32LE(16), 18);
      assert.equal(wav.readUInt32LE(24), 24000);
      assert.equal(wav.readUInt16LE(36), 0);
      assert.equal(wav.toString('ascii', 38, 42), 'data');
      assert.equal(wav.readUInt32LE(42), wav.length - 46);
      return wav;
    };
    const plain = await run(valid);
    assert.deepEqual(await run(valid), plain);
    assert.deepEqual(await run({ ...valid, id: '😀'.repeat(64) }), plain);
    assert.deepEqual(await run({ ...valid, chunks: [[false, 1, 2, 3]] }), plain);
    const ssml = await run({ ...valid, silences: [[]], segmentRates: [1] });
    // plain 与 SSML 统一按原 DLL 0f68d8 截断转 int16 并清零段首尾各 300 采样。
    assert.deepEqual(ssml, plain);
    assert.ok(plain.subarray(46, 646).every(n => n === 0));
    assert.ok(plain.subarray(-600).every(n => n === 0));
    // 验证超过旧 64 段上限的 65 段请求正常合成。
    const multi65 = await run({ ...valid, chunks: Array(65).fill(valid.chunks[0]) });
    assert.equal(multi65.length - 46, (plain.length - 46) * 65);
    const silence = await run({ ...valid, silences: [[{ phoneIndex: 1, durationMs: 100 }]], segmentRates: [1] });
    assert.equal(silence.length - ssml.length, 4800);
    const faster = await run({ ...valid, silences: [[]], segmentRates: [1.2] });
    assert.ok(faster.length < ssml.length);
    for (let speed = -10; speed <= 10; speed += 1) await run({ ...valid, speed });
    const joined = await run({ ...valid, chunks: [valid.chunks[0], valid.chunks[0]], silences: [[], []], segmentRates: [1, 1] });
    assert.deepEqual(joined.subarray(46), Buffer.concat([ssml.subarray(46), ssml.subarray(46)]));
  } finally {
    child.stdin.end();
    const [code] = await closed;
    assert.equal(code, 0);
  }
});

test('协议拒绝无效输入并退出；限制包含类型、音素、静音、倍率与行长', { skip: !available, timeout: 60000 }, () => {
  const invalid = [null, [], {}, { ...valid, id: 'a'.repeat(65) }, { ...valid, id: ['invalid-id'] },
    { ...valid, chunks: [] }, { ...valid, chunks: Array(257).fill([1]) },
    { ...valid, chunks: [[]] }, { ...valid, chunks: [Array(4097).fill(1)] },
    { ...valid, chunks: [Array(4096).fill(1), Array(4096).fill(1), Array(4096).fill(1), Array(4096).fill(1), [1]] },
    ...[-1, 192, true, 1.5, '1'].map(id => ({ ...valid, chunks: [[id]] })),
    ...[-11, 11, true, 1.1, null].map(speed => ({ ...valid, speed })),
    ...[[], [null], [[{ phoneIndex: true, durationMs: 0 }]], [[{ phoneIndex: 4, durationMs: 1 }]],
      [[{ phoneIndex: 0, durationMs: -1 }]], [[{ phoneIndex: 0, durationMs: true }]],
      [[{ phoneIndex: 0, durationMs: 120001 }]],
      [[{ phoneIndex: 0, durationMs: 70000 }, { phoneIndex: 1, durationMs: 70000 }]]].map(silences => ({ ...valid, silences })),
    ...[[], [true], [.01], [11], ['1']].map(segmentRates => ({ ...valid, segmentRates })),
    { ...valid, speed: 10, segmentRates: [10] },
    // 120 秒静音加原始音频超过总采样上限；慢速扩展另受 16 MiB WAV 限制。
    { ...valid, silences: [[{ phoneIndex: 1, durationMs: 120000 }]] },
    { ...valid, speed: -10, silences: [[{ phoneIndex: 1, durationMs: 119000 }]] }
  ];
  for (const input of invalid) {
    const result = execute(`${JSON.stringify(input)}\n`);
    assert.equal(result.status, 1, JSON.stringify(input).slice(0, 200));
    const messages = result.stdout.trim().split('\n').map(line => JSON.parse(line));
    assert.equal(messages[0].type, 'ready');
    assert.equal(messages[1].error, 'CPU 合成失败');
    assert.equal(messages[1].audio, undefined);
    assert.deepEqual(messages[1].id, input && !Array.isArray(input) ? input.id ?? null : null);
  }
  for (const input of ['{bad}\n', '{"id":"float","chunks":[[1]],"speed":1.0}\n']) {
    const result = execute(input);
    assert.equal(result.status, 1);
    assert.match(result.stdout, /CPU 合成失败/u);
  }
  const oversized = execute(' '.repeat(256 * 1024) + '\n');
  assert.equal(oversized.status, 1);
  assert.equal(oversized.stdout.trim(), '{"type":"ready"}');
});

test('CpuWorker.start 原生分支不执行 Python，不传授权；显式禁用选择 Python', { skip: !available }, async () => {
  for (const forcePython of [false, true]) {
    const seen = [];
    const service = await createCpuService({ phoneTable: new Map(), forcePython,
      python: 'test-python', spawnProcess(file, args, options) {
        seen.push({ file, args, options });
        return spawn(process.execPath, [path.join(__dirname, 'fixtures/cpu-worker.cjs'), 'ok'], options);
      } });
    try {
      service.pool.workers[0].start();
      assert.equal(seen.length, 1);
      assert.equal(seen[0].file, forcePython ? 'test-python' : binary);
      assert.deepEqual(seen[0].args, forcePython ? ['-u', path.resolve(__dirname, '../../microsoft-tts-vulkan-test/cpu_worker.py')] : []);
      assert.equal(seen[0].options.env.TTS_CPU_BUNDLE_DIR, bundleDir);
      if (!forcePython) assert.equal(seen[0].options.env.AASC_TTS_MODEL_LICENSE, undefined);
    } finally { await service.close(); }
  }
});

