/** 独立 CPU TTS 服务；HTTP 契约复用现有服务，支持原生 C++ worker 与 Python 回退。 */
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const express = require('express');

const CPU_ROOT = path.resolve(__dirname, '../microsoft-tts-vulkan-test');
const VOICE = 'Microsoft Xiaoxiao';
const MAX_AUDIO = 16 * 1024 * 1024;

function bounded(value, fallback, min, max, name) {
  const number = value === undefined ? fallback : Number(value);
  if (!Number.isInteger(number) || number < min || number > max) throw new Error(`${name} 参数无效`);
  return number;
}

function parseBoolFlag(value, fallback) {
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  return !['0', 'false', 'off'].includes(String(value).trim().toLowerCase());
}

function hasFile(file) {
  try { return fs.statSync(file).isFile(); } catch { return false; }
}

function runtimeOptions(environment = process.env) {
  const venv = path.join(CPU_ROOT, '.venv/bin/python3');
  const pureDir = path.join(__dirname, 'models/pure-cpp');
  const pureWorker = path.join(pureDir, 'aasc_tts_worker');
  const pureAvailable = hasFile(pureWorker) && hasFile(path.join(pureDir, 'manifest.json'));
  const defaultBundleDir = pureAvailable ? pureDir : path.join(__dirname, 'models/onnx-cpu');
  const defaultWorker = pureAvailable ? pureWorker : path.join(defaultBundleDir, 'native_cpu_worker');
  const bundleDir = environment.TTS_CPU_BUNDLE_DIR || defaultBundleDir;
  return {
    port: bounded(environment.PORT, 3001, 0, 65535, 'PORT'),
    host: '127.0.0.1',
    instanceId: environment.TTS_CPU_INSTANCE_ID || null,
    modelDir: environment.TTS_CPU_MODEL_DIR || path.join(__dirname, 'models/extracted'),
    bundleDir,
    // 显式空路径或 FORCE_PYTHON 可用于诊断、兼容测试和保留 Python 回退。
    nativeWorker: environment.TTS_CPU_NATIVE_WORKER === undefined
      ? (environment.TTS_CPU_BUNDLE_DIR ? path.join(bundleDir, 'native_cpu_worker') : defaultWorker)
      : environment.TTS_CPU_NATIVE_WORKER,
    forcePython: parseBoolFlag(environment.TTS_CPU_FORCE_PYTHON, false),
    forceJsFrontend: parseBoolFlag(environment.TTS_CPU_FORCE_JS_FRONTEND, false),
    python: environment.TTS_CPU_PYTHON || (fs.existsSync(venv) ? venv : 'python3'),
    winSaturate: parseBoolFlag(environment.TTS_CPU_WIN_SATURATE, true),
    workerCount: bounded(environment.TTS_CPU_WORKERS, 1, 1, 4, 'workers'),
    maxQueueLength: bounded(environment.TTS_CPU_MAX_QUEUE, 32, 1, 1000, 'maxQueue'),
    queueTimeoutMs: bounded(environment.TTS_CPU_QUEUE_TIMEOUT_MS, 20000, 1, 300000, 'queueTimeout'),
    requestTimeoutMs: bounded(environment.TTS_CPU_TIMEOUT_MS, 60000, 1, 300000, 'timeout'),
    startupTimeoutMs: bounded(environment.TTS_CPU_START_TIMEOUT_MS, 30000, 1, 300000, 'startupTimeout')
  };
}

function nativeReady(options) {
  try {
    return !options.forcePython && Boolean(options.nativeWorker) &&
      fs.statSync(options.nativeWorker).isFile() &&
      (hasFile(path.join(options.bundleDir, 'manifest.json')) || hasFile(path.join(options.bundleDir, 'bundle.json')));
  } catch (error) { return false; }
}

function sendError(response, status, message) {
  if (response.destroyed || response.writableEnded) return;
  response.status(status).json({ success: false, message, error: message });
}

class CpuWorker {
  constructor(pool, index) {
    this.pool = pool;
    this.name = `cpu-${index}`;
    this.ready = false;
    this.nativeFrontend = false;
    this.active = null;
    this.completedRequests = 0;
    this.failures = 0;
    this.child = null;
    this.restartTimer = null;
    this.killTimer = null;
  }

  start() {
    if (this.pool.closed) return;
    const options = this.pool.options;
    this.ready = false;
    this.nativeFrontend = false;
    this.buffer = '';
    try {
      const native = nativeReady(options);
      const environment = { ...process.env, TTS_CPU_MODEL_DIR: options.modelDir,
        TTS_CPU_BUNDLE_DIR: options.bundleDir, TTS_CPU_WIN_SATURATE: options.winSaturate ? '1' : '0' };
      // 原生进程只需要预解密包，避免将无用的模型授权继承到其环境中。
      if (native) delete environment.AASC_TTS_MODEL_LICENSE;
      const child = (options.spawnProcess || spawn)(native ? options.nativeWorker : options.python,
        native ? [] : ['-u', path.join(CPU_ROOT, 'cpu_worker.py')], {
        cwd: CPU_ROOT,
        env: environment,
        detached: process.platform !== 'win32',
        stdio: ['pipe', 'pipe', 'pipe']
      });
      this.child = child;
      child.stdout.on('data', (data) => this.receive(data));
      // 底层库原始诊断可能包含运行参数，只消费、不转发到主服务器日志。
      child.stderr.on('data', () => {});
      child.stdin.on('error', () => this.recycle('CPU worker 通信失败'));
      child.once('error', () => this.recycle('CPU worker 启动失败'));
      child.once('close', () => this.exited(child));
      this.initTimer = setTimeout(() => this.recycle('CPU worker 初始化超时'), options.startupTimeoutMs);
    } catch (error) {
      this.scheduleRestart();
    }
  }

  receive(data) {
    if (this.pool.closed || this.killTimer) return;
    this.buffer += data.toString('utf8');
    if (this.buffer.length > MAX_AUDIO * 1.4) { this.recycle('CPU worker 响应过大'); return; }
    let newline = this.buffer.indexOf('\n');
    while (newline >= 0) {
      const line = this.buffer.slice(0, newline);
      this.buffer = this.buffer.slice(newline + 1);
      try { this.message(JSON.parse(line)); }
      catch (error) { this.recycle('CPU worker 协议错误'); return; }
      newline = this.buffer.indexOf('\n');
    }
  }

  message(message) {
    if (message.type === 'fatal') { this.recycle('CPU 模型初始化失败'); return; }
    if (message.type === 'ready' && !this.ready && !this.active) {
      clearTimeout(this.initTimer);
      this.ready = true;
      this.nativeFrontend = Boolean(message.nativeFrontend);
      this.failures = 0;
      this.pool.drain();
      return;
    }
    const active = this.active;
    if (active && message.id === active.id && message.error && (message.status === 422 || message.status === 400)) {
      clearTimeout(this.requestTimer);
      this.active = null;
      this.pool.clear(active);
      sendError(active.res, message.status, message.error);
      this.pool.drain();
      return;
    }
    if (!active || message.id !== active.id || message.error || typeof message.audio !== 'string') {
      this.recycle('CPU worker 合成或协议失败'); return;
    }
    const audio = Buffer.from(message.audio, 'base64');
    if (audio.length < 44 || audio.length > MAX_AUDIO || audio.toString('ascii', 0, 4) !== 'RIFF' ||
        audio.toString('ascii', 8, 12) !== 'WAVE' || audio.readUInt32LE(4) + 8 !== audio.length) {
      this.recycle('CPU worker 音频无效'); return;
    }
    clearTimeout(this.requestTimer);
    this.active = null;
    this.completedRequests += 1;
    this.pool.clear(active);
    if (!active.res.destroyed) {
      active.res.setHeader('Content-Type', 'audio/wav');
      active.res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      active.res.end(audio);
    }
    this.pool.drain();
  }

  run(task) {
    this.active = task;
    task.worker = this;
    this.requestTimer = setTimeout(() => this.recycle('CPU 合成超时', 504), this.pool.options.requestTimeoutMs);
    try {
      const payload = task.rawRequest
        ? { id: task.id, ...task.rawRequest, speed: task.speed }
        : { id: task.id, chunks: task.chunks, speed: task.speed, ...task.audioOptions };
      this.child.stdin.write(`${JSON.stringify(payload)}\n`);
    } catch (error) { this.recycle('CPU worker 通信失败'); }
  }

  recycle(reason, status = 503) {
    this.ready = false;
    this.nativeFrontend = false;
    clearTimeout(this.initTimer);
    clearTimeout(this.requestTimer);
    if (this.active) {
      const active = this.active;
      this.active = null;
      this.pool.clear(active);
      sendError(active.res, status, reason);
    }
    this.buffer = '';
    const child = this.child;
    if (!child || this.killTimer) return;
    const terminate = (signal) => {
      // Linux 上回收独立 worker 的进程组；Windows 使用子进程句柄。
      try {
        if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, signal);
        else child.kill(signal);
      } catch (error) { child.kill(signal); }
    };
    terminate('SIGTERM');
    this.killTimer = setTimeout(() => terminate('SIGKILL'), 500);
  }

  exited(child) {
    if (this.child !== child) return;
    this.recycle('CPU worker 已退出');
    clearTimeout(this.killTimer);
    this.killTimer = null;
    this.child = null;
    this.scheduleRestart();
  }

  scheduleRestart() {
    this.failures += 1;
    if (this.pool.closed || this.failures > 3) return;
    this.restartTimer = setTimeout(() => this.start(), 250 * this.failures);
  }

  async close() {
    clearTimeout(this.restartTimer);
    const child = this.child;
    if (!child) return;
    await new Promise((resolve) => {
      child.once('close', resolve);
      this.recycle('CPU 服务正在停止');
    });
  }
}

class CpuPool {
  constructor(options) {
    this.options = options;
    this.queue = [];
    this.sequence = 0;
    this.closed = false;
    this.workers = Array.from({ length: options.workerCount }, (_, index) => new CpuWorker(this, index + 1));
  }

  clear(task) {
    clearTimeout(task.timer);
    task.res.removeListener('close', task.disconnect);
  }

  remove(task) {
    const index = this.queue.indexOf(task);
    if (index >= 0) this.queue.splice(index, 1);
    this.clear(task);
  }

  hasNativeFrontend() {
    return this.workers.some((worker) => worker.ready && worker.nativeFrontend);
  }

  enqueueRaw(res, rawRequest, speed) {
    if (this.closed) { sendError(res, 503, 'CPU 服务正在停止'); return; }
    if (this.queue.length >= this.options.maxQueueLength) { sendError(res, 503, 'TTS 队列已满'); return; }
    const task = { id: String(++this.sequence), res, rawRequest, speed };
    task.disconnect = () => {
      if (task.worker?.active === task) task.worker.recycle('请求连接已断开');
      else this.remove(task);
    };
    res.once('close', task.disconnect);
    task.timer = setTimeout(() => {
      this.remove(task); sendError(res, 503, 'TTS 排队超时');
    }, this.options.queueTimeoutMs);
    this.queue.push(task);
    this.drain();
  }

  enqueue(res, chunks, speed, audioOptions = {}) {
    if (this.closed) { sendError(res, 503, 'CPU 服务正在停止'); return; }
    if (this.queue.length >= this.options.maxQueueLength) { sendError(res, 503, 'TTS 队列已满'); return; }
    const task = { id: String(++this.sequence), res, chunks, speed, audioOptions };
    task.disconnect = () => {
      if (task.worker?.active === task) task.worker.recycle('请求连接已断开');
      else this.remove(task);
    };
    res.once('close', task.disconnect);
    task.timer = setTimeout(() => {
      this.remove(task); sendError(res, 503, 'TTS 排队超时');
    }, this.options.queueTimeoutMs);
    this.queue.push(task);
    this.drain();
  }

  drain() {
    if (this.closed) return;
    for (const worker of this.workers) {
      if (!worker.ready || worker.active) continue;
      let task = this.queue.shift();
      while (task?.res.destroyed) { this.clear(task); task = this.queue.shift(); }
      if (!task) break;
      clearTimeout(task.timer);
      worker.run(task);
    }
  }

  status() {
    const readyWorkers = this.workers.filter((worker) => worker.ready).length;
    return {
      engine: 'cpu', experimental: false, winSaturate: this.options.winSaturate, nativeFrontend: this.hasNativeFrontend(), instanceId: this.options.instanceId, ready: !this.closed && readyWorkers > 0,
      queueLength: this.queue.length, workerCount: this.workers.length, readyWorkers,
      maxQueueLength: this.options.maxQueueLength, queueTimeoutMs: this.options.queueTimeoutMs,
      workers: this.workers.map((worker) => ({
        name: worker.name, ready: worker.ready, busy: Boolean(worker.active), pending: worker.active ? 1 : 0,
        runActive: Boolean(worker.active), completedRequests: worker.completedRequests
      }))
    };
  }

  async close() {
    this.closed = true;
    for (const task of this.queue.splice(0)) { this.clear(task); sendError(task.res, 503, 'CPU 服务正在停止'); }
    await Promise.all(this.workers.map((worker) => worker.close()));
  }
}

async function createCpuService(overrides = {}) {
  const options = { ...runtimeOptions(), ...overrides };
  let frontend = null;
  let table = options.phoneTable || null;
  async function ensureJsFrontend() {
    if (!frontend) frontend = await import('../microsoft-tts-vulkan-test/text_frontend.mjs');
    if (!table) table = frontend.loadPhoneTable(options.modelDir);
    return { frontend, table };
  }
  // 非原生或显式指定 JS 前端时，启动即校验模型目录与音素表，保持原有启动失败契约
  if (!options.phoneTable && (!nativeReady(options) || options.forceJsFrontend)) {
    await ensureJsFrontend();
  }
  const pool = new CpuPool(options);
  const app = express();
  app.use(express.json({ limit: '16kb' }));
  app.use(express.urlencoded({ extended: false, limit: '16kb' }));
  app.get('/api/voices', (req, res) => res.json({ success: true, data: [VOICE] }));
  app.get('/api/tts/status', (req, res) => {
    const status = pool.status();
    res.status(status.ready ? 200 : 503).json(status);
  });
  let preparing = 0;
  const preprocessing = new Set();
  app.post('/api/tts', async (req, res) => {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    let preparationTimer, preparationExpired = false;
    preprocessing.add(controller);
    res.once('close', cancel);
    try {
      const { text, ssml, voice = VOICE, speed = 0 } = req.body || {};
      const hasText = Object.hasOwn(req.body || {}, 'text'), hasSsml = Object.hasOwn(req.body || {}, 'ssml');
      if (hasText === hasSsml) { sendError(res, 400, 'text 和 ssml 必须且只能提供一个'); return; }
      if (hasSsml && (typeof ssml !== 'string' || !ssml.trim())) { sendError(res, 400, 'ssml 必须为非空文本'); return; }
      if (hasText && (typeof text !== 'string' || !text.trim())) { sendError(res, 400, 'text 必须为非空文本'); return; }
      if (voice !== VOICE) { sendError(res, 422, 'CPU 实验仅支持 Microsoft Xiaoxiao 音色'); return; }
      if ((typeof speed !== 'number' && typeof speed !== 'string') || String(speed).trim() === '' ||
          !Number.isInteger(Number(speed)) || Number(speed) < -10 || Number(speed) > 10) {
        sendError(res, 400, 'speed 必须为 -10 到 10 的整数'); return;
      }
      if (preparing + pool.queue.length >= options.maxQueueLength + options.workerCount) { sendError(res, 503, 'TTS 队列已满'); return; }
      if (!options.forceJsFrontend && !options.phoneTable && pool.hasNativeFrontend()) {
        if (hasText && (/[<>]/u.test(text) || text.length > 8192 || text.includes('\0'))) {
          sendError(res, 422, '实验前处理暂不支持该字符'); return;
        }
        if (!res.destroyed) pool.enqueueRaw(res, hasSsml ? { ssml } : { text }, Number(speed));
        return;
      }
      preparing += 1;
      preparationTimer = setTimeout(() => { preparationExpired = true; controller.abort(); }, options.queueTimeoutMs);
      let chunks;
      try {
        const js = await ensureJsFrontend();
        chunks = hasSsml
          ? await (js.frontend.ssmlToSynthesisPlanAsync || js.frontend.ssmlToPhonemeChunksAsync)(ssml, js.table, { signal: controller.signal })
          : await js.frontend.textToPhonemeChunksAsync(text, js.table, { signal: controller.signal });
      }
      finally { preparing -= 1; }
      const plan = Array.isArray(chunks) ? { chunks } : chunks;
      const audioOptions = hasSsml ? { ...(plan.silences === undefined ? {} : { silences: plan.silences }),
        ...(plan.segmentRates === undefined ? {} : { segmentRates: plan.segmentRates }) } : {};
      if (!res.destroyed) pool.enqueue(res, plan.chunks, Number(speed), audioOptions);
    } catch (error) {
      // 前处理错误只含输入规则或缺失音素，不包含模型授权和运行库异常。
      sendError(res, pool.closed || preparationExpired ? 503 : (error.status || 422), preparationExpired ? 'TTS 前处理排队超时' : error.message);
    } finally {
      clearTimeout(preparationTimer);
      preprocessing.delete(controller);
      res.removeListener('close', cancel);
    }
  });
  app.use((error, req, res, next) => sendError(res, error.type === 'entity.too.large' ? 413 : 400, '请求体无效'));
  let server;
  return {
    pool,
    async start() {
      if (server) return server.address();
      await new Promise((resolve, reject) => {
        server = app.listen(options.port, options.host, resolve);
        server.once('error', reject);
      });
      for (const worker of pool.workers) worker.start();
      return server.address();
    },
    async close() {
      for (const controller of preprocessing) controller.abort();
      await pool.close();
      if (!options.phoneTable && frontend && table) await frontend.closePhoneTable(table);
      if (!server) return;
      server.closeIdleConnections?.();
      await new Promise((resolve) => server.close(resolve));
      server = null;
    }
  };
}

async function main() {
  if (!nativeReady(runtimeOptions()) && !process.env.AASC_TTS_MODEL_LICENSE) throw new Error('CPU 服务缺少环境授权 AASC_TTS_MODEL_LICENSE');
  const service = await createCpuService();
  const address = await service.start();
  console.log(`独立 CPU TTS 服务监听 ${address.address}:${address.port}`);
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, async () => { await service.close(); process.exit(0); });
}

if (require.main === module) main().catch(() => { console.error('CPU TTS 服务启动失败，请检查配置和依赖'); process.exitCode = 1; });
module.exports = { createCpuService, runtimeOptions, nativeReady };
