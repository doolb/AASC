'use strict';

// 对应 docs/spec/tts.md。所有可执行文件、权重与语言资源的摘要均来自签名代码包。
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { downloadRemoteFile, hashFile } = require('../llm/llm-model-download-service');
const release = require('./windows-tts-files.json');
const defaults = new Set(['http://127.0.0.1:3001/api/tts', 'http://localhost:3001/api/tts',
    'http://192.168.1.16:3000/api/tts']);

function supportsWindowsTts(host, android) {
    return !android && host.platform === 'win32' && host.arch === 'x64';
}

function sourceUrl(file, version) {
    const folder = file.language ? 'tts' : 'windows-tts/' + version;
    return 'https://c.aasc.us/mnt/aimodel/' + folder + '/' + encodeURIComponent(file.name);
}

async function matches(target, file, signal) {
    try {
        const stat = await fs.lstat(target);
        if (!stat.isFile()) throw new Error('资源路径必须是普通文件');
        return stat.size === file.size && await hashFile(target, signal) === file.sha256;
    } catch (error) {
        if (error.code === 'ENOENT') return false;
        throw error;
    }
}

async function installWindowsTts({ root, signal, notify, manifest = release, download = downloadRemoteFile, retryMs = 1000 }) {
    const { version, files } = manifest;
    // 固定版本目录位于程序数据根，避开可通过静态资源或上传接口访问的路径。
    const base = path.join(root, 'windows-tts');
    const directory = path.join(base, version);
    for (const folder of [base, directory]) {
        await fs.mkdir(folder, { recursive: true });
        if (!(await fs.lstat(folder)).isDirectory()) throw new Error('TTS 缓存目录无效');
    }
    const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
    const stage = await fs.mkdtemp(path.join(directory, '.download-'));
    try {
        let completed = 0;
        for (const file of files) {
            signal.throwIfAborted();
            const target = path.join(directory, file.name);
            const partial = path.join(stage, file.name);
            const report = (state, attempt = 1, bytes = 0) => notify({ state, filename: file.name,
                completedBytes: completed + bytes, totalBytes, attempt });
            report('checking');
            if (await matches(target, file, signal)) {
                completed += file.size;
                continue;
            }
            for (let attempt = 1; attempt <= 3; attempt++) {
                signal.throwIfAborted();
                report('downloading', attempt);
                try {
                    let last = Date.now();
                    await download(sourceUrl(file, version), partial, { signal, expectedSize: file.size,
                        onBytes: bytes => {
                            if (Date.now() - last < 500) return;
                            last = Date.now();
                            report('downloading', attempt, bytes);
                        } });
                    if (!await matches(partial, file, signal)) throw new Error('大小或 SHA-256 校验失败');
                    signal.throwIfAborted();
                    await fs.rename(partial, target);
                    break;
                } catch (error) {
                    signal.throwIfAborted();
                    if (attempt === 3 || ['ENOSPC', 'EACCES', 'EPERM'].includes(error.code)) {
                        throw new Error(file.name + ' · ' + error.message, { cause: error });
                    }
                    await fs.rm(partial, { force: true });
                    report('retrying', attempt + 1);
                    await delay(retryMs * attempt, undefined, { signal });
                }
            }
            completed += file.size;
        }
        // 原生引擎优先读取 weights-manifest.json，不能让未签名的旁路文件覆盖已核验的 manifest.json。
        try {
            await fs.lstat(path.join(directory, 'weights-manifest.json'));
            throw new Error('TTS 目录含额外权重清单，请移走 weights-manifest.json');
        } catch (error) {
            if (error.code !== 'ENOENT') throw error;
        }
        return directory;
    } finally {
        await fs.rm(stage, { recursive: true, force: true });
    }
}

async function createNativeService(directory, port, spawnProcess = spawn) {
    const { createCpuService } = require(path.join(directory, 'tts-cpu.cjs'));
    const executable = path.join(directory, 'aasc_tts_worker.exe');
    return createCpuService({ port, modelDir: directory, bundleDir: directory, nativeWorker: executable,
        forcePython: false, forceJsFrontend: false, workerCount: 1,
        spawnProcess: (command, args, options) => {
            if (command !== executable) throw new Error('TTS 原生程序缺失');
            // 以宽字符工作目录启动，C++ 文件流只接触相对 ASCII 文件名。无需 Python、Wine 或额外 DLL。
            return spawnProcess(command, args, { ...options, cwd: directory, windowsHide: true, detached: false,
                env: { SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP,
                    TTS_CPU_MODEL_DIR: '.', TTS_CPU_BUNDLE_DIR: '.', TTS_CPU_WIN_SATURATE: '1' } });
        } });
}

// 开关与任务共用一份进程。手工任务临时指定端口，结束后恢复自动模式或外部地址。
class WindowsTts {
    constructor({ root, changed, install = installWindowsTts, create = createNativeService }) {
        this.root = root;
        this.changed = changed;
        this.install = install;
        this.create = create;
        this.pending = Promise.resolve();
        this.status = { state: 'disabled' };
    }

    configure(enabled, serviceUrl) {
        this.enabled = enabled;
        this.serviceUrl = serviceUrl;
        const port = this.taskPort || 0;
        const active = enabled && (!serviceUrl || defaults.has(serviceUrl) || this.taskPort);
        if (active && this.controller && this.port === port && this.status.state !== 'failed') return this.pending;
        this.controller?.abort();
        this.controller = null;
        this.url = null;
        clearInterval(this.monitor);
        const previous = this.service;
        this.service = null;
        this.pending = this.pending.then(async () => {
            if (previous) await previous.close();
        }).catch(error => console.error('[TTS] 关闭失败', error.message));
        if (!active) {
            this.status = { state: enabled ? 'external' : 'disabled' };
            this.changed();
            return this.pending;
        }
        const controller = this.controller = new AbortController();
        const { signal } = controller;
        this.port = port;
        const notify = status => {
            if (signal.aborted) return;
            this.status = status;
            this.changed();
        };
        notify({ state: 'checking' });
        this.pending = this.pending.then(async () => {
            let service;
            try {
                signal.throwIfAborted();
                const directory = await this.install({ root: this.root, signal, notify });
                signal.throwIfAborted();
                notify({ state: 'loading' });
                service = await this.create(directory, port);
                signal.throwIfAborted();
                const address = await service.start();
                const until = Date.now() + 30000;
                const ready = () => service.pool.hasNativeFrontend();
                while (!ready()) {
                    if (Date.now() > until) throw new Error('晓晓语音引擎启动超时，请检查程序与系统运行库');
                    await delay(100, undefined, { signal });
                }
                signal.throwIfAborted();
                this.service = service;
                this.url = 'http://127.0.0.1:' + address.port + '/api/tts';
                notify({ state: 'ready' });
                // CPU 服务内部负责有限次重启。运行中退出时及时撤销就绪状态。
                let unavailableSince;
                this.monitor = setInterval(() => {
                    if (ready()) {
                        unavailableSince = null;
                        if (this.status.state !== 'ready') notify({ state: 'ready' });
                        return;
                    }
                    unavailableSince ||= Date.now();
                    if (Date.now() - unavailableSince > 30000) {
                        clearInterval(this.monitor);
                        notify({ state: 'failed', error: '语音引擎已退出' });
                    } else if (this.status.state !== 'loading') notify({ state: 'loading' });
                }, 1000);
                this.monitor.unref();
            } catch (error) {
                if (service) await service.close().catch(() => {});
                if (!signal.aborted) notify({ state: 'failed', error: error.message });
            }
        });
        return this.pending;
    }

    resolveUrl() {
        if (this.status.state === 'external') return undefined;
        if (this.status.state === 'failed') throw new Error('服务器语音生成失败，关闭再开启可重试 · ' + this.status.error);
        if (this.status.state !== 'ready' || !this.service?.pool.hasNativeFrontend()) {
            throw new Error('服务器语音引擎未就绪，请在声纹面板查看下载和加载状态');
        }
        return this.url;
    }

    async startTask(port) {
        if (!this.enabled) throw new Error('请先启用服务器语音生成');
        if (this.taskPort) throw new Error('Windows TTS 任务已在运行');
        this.taskPort = port;
        const stop = async () => {
            this.taskPort = null;
            await this.configure(this.enabled, this.serviceUrl);
        };
        try {
            await this.configure(true, this.serviceUrl);
            const serviceUrl = this.resolveUrl();
            return { stop, getStatus: () => ({ engine: 'cpu', port, serviceUrl,
                status: this.status.state === 'ready' ? 'running' : this.status.state }) };
        } catch (error) {
            await stop();
            throw error;
        }
    }
}

module.exports = { WindowsTts, supportsWindowsTts, installWindowsTts, createNativeService, sourceUrl };
