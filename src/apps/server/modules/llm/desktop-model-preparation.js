'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { downloadRemoteFile, hashFile } = require('./llm-model-download-service');

// 内容以随服务签名发布的定义为准。本地清单不能把自动下载重定向到其他模型或目录。
async function prepareDesktopModel({ manifest, modelId, signal, notify, download = downloadRemoteFile, retryMs = 1000 }) {
    const definition = manifest.findDefinition(modelId);
    const pinned = manifest.desktopDefinition;
    if (!definition?.enabled || !pinned || definition.directory !== pinned.directory ||
        definition.revision !== pinned.revision || JSON.stringify(definition.files) !== JSON.stringify(pinned.files)) {
        throw new Error('本地 LLM 清单与服务版本不匹配，请检查 res/models/llm/manifest.json');
    }
    const directory = manifest.getModelDirectory(modelId);
    await fs.mkdir(directory, { recursive: true });
    if (!(await fs.lstat(directory)).isDirectory()) throw new Error('模型目录必须是普通目录');
    const totalBytes = definition.files.reduce((sum, file) => sum + file.expectedSize, 0);
    const stage = await fs.mkdtemp(path.join(directory, '.prepare-'));
    try {
        let completed = 0;
        let changed = false;
        for (const file of definition.files) {
            signal.throwIfAborted();
            const filename = file.name;
            const target = manifest.resolveDefinitionFile(definition, filename);
            const remote = manifest.resolveRemoteDownload(modelId, filename);
            const report = (state, bytes = 0, attempt = 1) => notify({
                state, filename, attempt, totalBytes, completedBytes: completed + bytes
            });
            report('checking');
            const current = await fs.lstat(target).catch(error => {
                if (error.code !== 'ENOENT') throw error;
                return null;
            });
            if (current && !current.isFile()) throw new Error(`模型路径不是普通文件：${filename}`);
            if (current?.size === remote.size && await hashFile(target, signal) === remote.sha256) {
                completed += remote.size;
                continue;
            }

            // 相同长度的坏文件仍可能通过旧标记的快速检查，修复失败时不能继续报告可用。
            if (!changed && manifest.readCacheMarker(definition)?.modelId === modelId) {
                await fs.unlink(path.join(directory, '.manifest.json'));
            }
            const partial = path.join(stage, filename);
            for (let attempt = 1; attempt <= 3; attempt++) {
                signal.throwIfAborted();
                report('downloading', 0, attempt);
                try {
                    let last = Date.now();
                    await download(remote.url, partial, { expectedSize: remote.size, signal, onBytes: bytes => {
                        if (Date.now() - last < 500) return;
                        last = Date.now();
                        report('downloading', bytes, attempt);
                    } });
                    if ((await fs.stat(partial)).size !== remote.size) throw new Error('文件大小不符');
                    if (await hashFile(partial, signal) !== remote.sha256) throw new Error('SHA-256 校验失败');
                    break;
                } catch (error) {
                    signal.throwIfAborted();
                    if (attempt === 3 || ['ENOSPC', 'EACCES', 'EPERM'].includes(error.code)) {
                        throw new Error(`${filename} · ${error.message}`, { cause: error });
                    }
                    await fs.rm(partial, { force: true });
                    report('retrying', 0, attempt + 1);
                    await delay(retryMs * attempt, undefined, { signal });
                }
            }
            signal.throwIfAborted();
            // 仅替换已验证的单个文件，失败后重试可复用其余文件。保留用户修改过的配置。
            if (current && filename.endsWith('.json')) {
                await fs.copyFile(target, `${target}.backup-${path.basename(stage)}`, fs.constants.COPYFILE_EXCL);
            }
            await fs.rename(partial, target);
            completed += remote.size;
            changed = true;
        }
        signal.throwIfAborted();
        if (changed || !manifest.isModelCacheReady(definition)) {
            const marker = path.join(stage, '.manifest.json');
            await fs.writeFile(marker, JSON.stringify({ version: 1, modelId, revision: definition.revision,
                files: definition.files.map(file => ({ name: file.name, size: file.expectedSize, sha256: file.expectedSha256 })) }));
            signal.throwIfAborted();
            await fs.rename(marker, path.join(directory, '.manifest.json'));
        }
        if (!manifest.isModelCacheReady(definition)) throw new Error('模型缓存未就绪');
    } finally {
        await fs.rm(stage, { recursive: true, force: true });
    }
}

// 开关管理下载生命周期。网关只负责按需加载 GPU，多个网关共享同一次下载和校验。
class DesktopModelPreparation {
    constructor({ manifest, modelId, changed, prepare = prepareDesktopModel }) {
        this.manifest = manifest;
        this.modelId = modelId;
        this.changed = changed;
        this.prepare = prepare;
        this.pending = Promise.resolve();
        this.status = null;
    }
    setEnabled(enabled) {
        if (!enabled) {
            this.controller?.abort();
            this.controller = null;
            this.status = null;
            return;
        }
        if (this.controller && this.status?.state !== 'download_failed') return;
        const controller = this.controller = new AbortController();
        const notify = status => {
            if (this.controller !== controller) return;
            this.status = status;
            this.changed(status);
        };
        notify({ state: 'checking' });
        // 等待上一次取消清理完成，快速关开也不会并发安装。
        const previous = this.pending;
        this.pending = (async () => {
            try {
                await previous;
                controller.signal.throwIfAborted();
                await this.prepare({ manifest: this.manifest, modelId: this.modelId, signal: controller.signal, notify });
                notify({ state: 'prepared' });
            } catch (error) {
                if (!controller.signal.aborted) notify({ state: 'download_failed', error: error.message });
            }
        })();
    }
}

module.exports = { DesktopModelPreparation, prepareDesktopModel };
