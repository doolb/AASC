'use strict';

const { spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');
const readline = require('node:readline');
const path = require('node:path');
const { verifyRuntime } = require('./runtime-manifest');

// 每种能力独享一个常驻进程。进程退出和超时会结束全部在途任务，下一次请求才重建。
class DesktopGpuClient extends EventEmitter {
    constructor({ kind, init, executable, maxQueueLength = 8, timeoutMs = 120000, spawnProcess = spawn } = {}) {
        super();
        this.kind = kind;
        this.init = init;
        const root = process.env.AASC_CODE_ROOT || path.resolve(__dirname, '../../..');
        // 平台可执行文件名以运行清单校验结果为准，显式路径仅用于测试或开发构建。
        this.executable = executable;
        this.runtimeDirectory = executable ? null : path.join(root, 'src/native/gpu-inference/runtime', `${process.platform}-${process.arch}`);
        this.maxQueueLength = maxQueueLength;
        this.timeoutMs = timeoutMs;
        this.spawnProcess = spawnProcess;
        this.status = { ready: false, backend: null, device: null, error: null };
        this.sequence = 0;
        this.queue = [];
        this.child = null;
        this.active = null;
        this.starting = null;
        this.destroyed = false;
    }

    isReady() { return this.status.ready === true; }
    snapshot() { return { ...this.status, queueDepth: this.queue.length, activeRequests: this.active ? 1 : 0 }; }
    setStatus(next) {
        this.status = { ...this.status, ...next };
        // 进程退出后不再沿用上一次成功加载的内核与硬件运行指标。
        if (!this.status.ready) {
            for (const key of ['kernel', 'requestedKernel', 'fallbackReason', 'driverVersion', 'vulkanVersion',
                'subgroupSize', 'memorySummary', 'allocatedDeviceMiB', 'modelLoadMs', 'timestampSupported', 'profileEnabled']) {
                delete this.status[key];
            }
        }
        this.emit('status', this.snapshot());
    }

    async start() {
        if (this.destroyed) throw new Error('GPU 执行器已释放');
        if (this.isReady()) return this.status;
        if (this.starting) return this.starting;
        if (this.runtimeDirectory) {
            try { this.executable = verifyRuntime(this.runtimeDirectory, this.kind); }
            catch (error) { this.setStatus({ ready: false, error: error.message }); throw error; }
        }
        const starting = new Promise((resolve, reject) => {
            let ready = false;
            let stderr = '';
            const child = this.spawnProcess(this.executable, [], {
                windowsHide: true,
                stdio: ['pipe', 'pipe', 'pipe'],
                env: { ...process.env, EGL_PLATFORM: process.env.EGL_PLATFORM || 'surfaceless' }
            });
            this.child = child;
            const timer = setTimeout(() => fail(new Error('GPU 引擎初始化超时')), this.timeoutMs);
            const fail = error => {
                clearTimeout(timer);
                if (this.abortStart === abortStart) this.abortStart = null;
                if (!ready) reject(error);
                if (this.child !== child) return;
                this.child = null;
                child.kill('SIGKILL');
                this.setStatus({ ready: false, error: error.message });
                this.failPending(error);
            };
            const abortStart = error => fail(error);
            this.abortStart = abortStart;
            child.on('error', error => fail(new Error(`GPU 程序启动失败: ${error.message}`)));
            child.on('exit', (code, signal) => {
                // STATUS_DLL_NOT_FOUND 可由驱动缺少 Vulkan 加载器引起，进程进入 main 前没有 stderr。
                if (process.platform === 'win32' && (code >>> 0) === 0xc0000135)
                    return fail(new Error('GPU 程序缺少 DLL，请检查显卡驱动与 vulkan-1.dll'));
                fail(new Error(`GPU 程序退出(${signal || code}): ${stderr.slice(-1500)}`));
            });
            child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-8192); });
            child.stdin.on('error', error => fail(error));
            const lines = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
            lines.on('line', line => {
                if (this.child !== child) return;
                try {
                    if (line.length > 2 * 1024 * 1024) throw new Error('GPU 响应过大');
                    const event = JSON.parse(line);
                    if (event.type === 'ready') {
                        if (ready) return;
                        if (!event.device || /llvmpipe|lavapipe|software|swiftshader/i.test(event.device)) {
                            throw new Error('需要硬件 GPU，软件渲染设备不可用');
                        }
                        ready = true;
                        if (this.abortStart === abortStart) this.abortStart = null;
                        clearTimeout(timer);
                        this.setStatus({ ready: true, error: null, backend: event.backend, device: event.device,
                            // 以管线创建成功之后的实际结果为准，不能用启动参数推断。
                            kernel: typeof event.kernel === 'string' && event.kernel.trim() ? event.kernel.trim() : undefined,
                            requestedKernel: typeof event.requestedKernel === 'string' && event.requestedKernel.trim() ? event.requestedKernel.trim() : undefined,
                            fallbackReason: typeof event.fallbackReason === 'string' && event.fallbackReason.trim() ? event.fallbackReason.trim() : undefined,
                            driverVersion: typeof event.driverVersion === 'string' && event.driverVersion.trim() ? event.driverVersion.trim() : undefined,
                            vulkanVersion: typeof event.vulkanVersion === 'string' && event.vulkanVersion.trim() ? event.vulkanVersion.trim() : undefined,
                            subgroupSize: Number.isSafeInteger(event.subgroupSize) && event.subgroupSize > 0 ? event.subgroupSize : undefined,
                            memorySummary: typeof event.memorySummary === 'string' && event.memorySummary.trim() ? event.memorySummary.trim() : undefined,
                            allocatedDeviceMiB: Number.isFinite(event.allocatedDeviceMiB) && event.allocatedDeviceMiB >= 0 ? event.allocatedDeviceMiB : undefined,
                            modelLoadMs: Number.isFinite(event.modelLoadMs) && event.modelLoadMs >= 0 ? event.modelLoadMs : undefined,
                            timestampSupported: typeof event.timestampSupported === 'boolean' ? event.timestampSupported : undefined,
                            profileEnabled: typeof event.profileEnabled === 'boolean' ? event.profileEnabled : undefined,
                            localMemoryMiB: event.localMemoryMiB });
                        resolve(this.status);
                        this.drain();
                        return;
                    }
                    if (event.type === 'fatal') throw new Error(event.error || 'GPU 初始化失败');
                    const current = this.active;
                    if (!current || event.id !== current.id) return;
                    if (event.type === 'chunk') {
                        clearTimeout(current.timer);
                        current.timer = setTimeout(() => fail(new Error('GPU 请求活动超时')), this.timeoutMs);
                        current.onChunk?.(event.text || '');
                        return;
                    }
                    if (!['result', 'error'].includes(event.type)) return;
                    clearTimeout(current.timer);
                    this.active = null;
                    if (event.type === 'error') current.reject(new Error(event.error || 'GPU 推理失败'));
                    else current.resolve(event);
                    this.drain();
                } catch (error) { fail(error); }
            });
            child.stdin.write(JSON.stringify({ type: 'init', ...this.init }) + '\n');
        });
        this.starting = starting;
        try { return await starting; } finally { if (this.starting === starting) this.starting = null; }
    }

    async request(payload, { id = `${this.kind}-${++this.sequence}`, onChunk, signal } = {}) {
        if (signal?.aborted) throw new Error('GPU 请求已取消');
        if (this.queue.length + (this.active ? 1 : 0) >= this.maxQueueLength) {
            throw Object.assign(new Error('GPU 队列已满'), { statusCode: 429 });
        }
        const promise = new Promise((resolve, reject) => {
            const entry = { id, payload, onChunk, resolve, reject };
            const abort = () => this.cancel(id);
            if (signal) {
                signal.addEventListener('abort', abort, { once: true });
                const done = callback => value => { signal.removeEventListener('abort', abort); callback(value); };
                entry.resolve = done(resolve); entry.reject = done(reject);
            }
            this.queue.push(entry);
        });
        // 初始化失败由failPending统一拒绝请求；避免制造未被消费的启动Promise。
        this.start().catch(error => this.failPending(error));
        this.drain();
        return promise;
    }

    drain() {
        if (!this.isReady() || this.active || !this.child || this.queue.length === 0) return;
        const entry = this.queue.shift();
        this.active = entry;
        entry.timer = setTimeout(() => this.stop(new Error('GPU 请求活动超时')), this.timeoutMs);
        this.child.stdin.write(JSON.stringify({ ...entry.payload, id: entry.id }) + '\n');
    }

    cancel(id) {
        const index = this.queue.findIndex(entry => entry.id === id);
        if (index >= 0) { this.queue.splice(index, 1)[0].reject(new Error('GPU 请求已取消')); return true; }
        if (this.active?.id !== id) return false;
        // 原生任务可能正在等待GPU fence，杀掉所属进程确保取消后不再继续生成。
        const waiting = this.queue.splice(0);
        this.stop(new Error('GPU 请求已取消'));
        this.queue.push(...waiting);
        this.starting = null;
        if (this.queue.length) this.start().catch(error => this.failPending(error));
        return true;
    }

    failPending(error) {
        if (this.active) { clearTimeout(this.active.timer); this.active.reject(error); this.active = null; }
        for (const entry of this.queue.splice(0)) entry.reject(error);
    }

    stop(error = new Error('GPU 执行器已停止')) {
        this.abortStart?.(error);
        this.child?.kill('SIGKILL'); this.child = null;
        this.setStatus({ ready: false, error: error.message });
        this.failPending(error);
    }
    destroy() { this.destroyed = true; this.stop(); }
}

module.exports = { DesktopGpuClient };
