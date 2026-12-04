'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');

// 对应docs/spec/server-llm-media-search.md：应用数据库与系统updatedb完全分开。
function inside(root, candidate) {
    const relative = path.relative(root, candidate);
    return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}
function normalizeRoot(value) {
    if (value === undefined || value === null || value === '') return '';
    if (typeof value !== 'string' || value.includes('\0') || !path.isAbsolute(value.trim())) throw new Error('媒体根路径必须为绝对目录');
    return path.resolve(value.trim());
}
async function collectMappings(root) {
    const realRoot = await fs.realpath(root);
    if (!(await fs.stat(realRoot)).isDirectory()) throw new Error('媒体根路径不是目录');
    const mappings = [{ realRoot, webPrefix: '' }];
    const queue = [{ directory: realRoot, prefix: '', depth: 0 }];
    let visited = 0, examined = 0, truncated = false;
    const deadline = Date.now() + 1500;
    // 只遍历声明根下的普通目录来发现链接，不递归进入链接目标，避免/mnt反复展开。
    while (queue.length && visited++ < 512) {
        const current = queue.shift();
        let entries;
        try { entries = await fs.opendir(current.directory); } catch { continue; }
        for await (const entry of entries) {
            if (++examined > 8000 || Date.now() > deadline) { truncated = true; break; }
            const absolute = path.join(current.directory, entry.name), prefix = `${current.prefix}/${entry.name}`;
            if (entry.isSymbolicLink()) {
                try {
                    const target = await fs.realpath(absolute);
                    if ((await fs.stat(target)).isDirectory() && !inside(target, realRoot)) {
                        if (mappings.length >= 64) { truncated = true; continue; }
                        mappings.push({ realRoot: target, webPrefix: prefix });
                    }
                } catch { /* 断链不进入索引；普通HTTP浏览仍由提供器处理。 */ }
            }
            if (entry.isDirectory() && !['.git', '.hg', '.svn'].includes(entry.name)) {
                if (current.depth >= 7) { truncated = true; continue; }
                queue.push({ directory: absolute, prefix, depth: current.depth + 1 });
            }
        }
        if (examined > 8000 || Date.now() > deadline) break;
    }
    return { mappings, truncated: truncated || queue.length > 0 };
}

function runCommand(command, args, { signal, timeoutMs = 10000, maxBytes = 8 * 1024 * 1024, acceptOne = false } = {}) {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) { reject(new Error('搜索已取消')); return; }
        const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
        const chunks = []; let bytes = 0, errorText = '', failure = null, truncated = false, killTimer;
        const stop = error => {
            failure ||= error;
            child.kill('SIGTERM');
            killTimer ||= setTimeout(() => child.kill('SIGKILL'), 1000);
        };
        const abort = () => stop(new Error('搜索已取消'));
        signal?.addEventListener('abort', abort, { once: true });
        const timer = setTimeout(() => stop(new Error('媒体索引操作超时')), timeoutMs);
        child.stdout.on('data', chunk => {
            const remaining = maxBytes - bytes;
            if (remaining > 0) { chunks.push(chunk.subarray(0, remaining)); bytes += Math.min(remaining, chunk.length); }
            if (chunk.length > remaining) { truncated = true; stop(null); }
        });
        child.stderr.on('data', chunk => { if (errorText.length < 1500) errorText += chunk.toString(); });
        const finish = (error, code) => {
            clearTimeout(timer); clearTimeout(killTimer); signal?.removeEventListener('abort', abort);
            if (error || failure) { reject(error || failure); return; }
            if (!truncated && code !== 0 && !(acceptOne && code === 1)) { reject(new Error(errorText.trim() || `${command}退出码${code}`)); return; }
            let output = Buffer.concat(chunks);
            // 输出预算截断时只处理完整NUL记录，不能把半个路径误认为文件。
            if (truncated) output = output.subarray(0, Math.max(0, output.lastIndexOf(0) + 1));
            resolve({ output, truncated });
        };
        child.once('error', error => finish(error));
        child.once('close', code => finish(null, code));
    });
}

class MediaLibraryIndex {
    constructor({ directory, run = runCommand, platform = process.platform } = {}) {
        this.directory = directory; this.run = run; this.platform = platform;
        this.jobs = new Map(); this.queue = Promise.resolve(); this.closed = false;
    }
    database(root) { return path.join(this.directory, `${createHash('sha256').update(root).digest('hex')}.db`); }
    status(id) { const job = this.jobs.get(id); return job ? { ...job, controller: undefined } : { state: 'not_built' }; }
    async persistedStatus(id, root, mappings) {
        const current = this.jobs.get(id);
        if (current?.root === root && current.state !== 'ready') return this.status(id);
        try {
            const mapped = mappings || (await collectMappings(root)).mappings;
            const stats = await Promise.all(mapped.map(value => fs.stat(this.database(value.realRoot))));
            return { state: 'ready', root, updatedAt: new Date(Math.min(...stats.map(value => value.mtimeMs))).toISOString(), error: null };
        } catch { return { state: 'not_built', root }; }
    }
    async refresh(id, root) {
        if (this.closed) throw new Error('媒体索引服务正在关闭');
        if (this.platform !== 'linux') throw new Error('独立locate索引仅支持Linux');
        const previous = this.jobs.get(id);
        if (previous && ['queued', 'building'].includes(previous.state) && previous.root === root && !previous.controller.signal.aborted) return this.status(id);
        if (previous && ['queued', 'building'].includes(previous.state)) previous.controller.abort();
        const job = { state: 'queued', root, updatedAt: null, error: null, controller: new AbortController() };
        this.jobs.set(id, job);
        this.queue = this.queue.catch(() => {}).then(async () => {
            try {
                if (job.controller.signal.aborted) throw new Error('索引已取消');
                job.state = 'building';
                const { mappings } = await collectMappings(root);
                await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
                const roots = [...new Set(mappings.map(value => value.realRoot))];
                for (const real of roots) {
                    const destination = this.database(real), temporary = `${destination}.${randomUUID()}.tmp`;
                    try {
                        await this.run('updatedb', ['--config-file', '/dev/null', '-l', '0', '-U', real, '-o', temporary,
                            '--prunepaths', '', '--prunefs', 'proc sysfs devtmpfs tmpfs', '--prunenames', '.git .hg .svn', '--prune-bind-mounts', 'no'],
                        { signal: job.controller.signal, timeoutMs: 600000 });
                        if (job.controller.signal.aborted) throw new Error('索引已取消');
                        await fs.chmod(temporary, 0o600);
                        await fs.rename(temporary, destination);
                    } finally { await fs.rm(temporary, { force: true }).catch(() => {}); }
                }
                job.state = 'ready'; job.updatedAt = new Date().toISOString();
            } catch (error) { job.state = job.controller.signal.aborted ? 'cancelled' : 'failed'; job.error = error.message; }
        });
        return this.status(id);
    }
    cancel(id) { this.jobs.get(id)?.controller.abort(); return this.status(id); }
    async close() {
        this.closed = true;
        for (const job of this.jobs.values()) job.controller.abort();
        let timer;
        try { await Promise.race([this.queue.catch(() => {}), new Promise(resolve => { timer = setTimeout(resolve, 2000); })]); }
        finally { clearTimeout(timer); }
    }
    async query(mappings, keyword, signal) {
        if (this.platform !== 'linux') throw new Error('此平台使用目录搜索');
        const roots = [...new Set(mappings.map(value => value.realRoot))];
        const databases = [];
        for (const root of roots) { try { await fs.access(this.database(root)); databases.push(this.database(root)); } catch { /* 未构建的目录仍可使用系统索引。 */ } }
        // 使用字面glob让plocate利用索引加速；转义用户的glob字符，不走全库正则扫描。
        const pattern = `*${keyword.replace(/[\\*?\[\]]/g, '\\$&')}*`;
        const args = ['-0', '-i', '-b', '--', pattern];
        // 有应用DB时优先查私有索引，尚未建齐的目录由有界遍历补查。
        if (databases.length) args.unshift('-d', databases.join(':'));
        const result = await this.run('locate', args, { signal, acceptOne: true });
        return { paths: result.output.toString('utf8').split('\0').filter(Boolean), truncated: result.truncated,
            complete: databases.length === roots.length };
    }
}
module.exports = { MediaLibraryIndex, collectMappings, inside, normalizeRoot, runCommand };
