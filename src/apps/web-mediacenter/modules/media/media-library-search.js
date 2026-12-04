'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { MediaLibraryIndex, collectMappings, inside } = require('./media-library-index');

// 对应docs/spec/server-llm-media-search.md：locate和遍历共用媒体项构造及URL契约。
class MediaLibrarySearch {
    constructor(manager, options = {}) {
        this.manager = manager;
        this.index = options.index || new MediaLibraryIndex({ directory: options.directory });
        this.scanBudget = options.scanBudget || 5000;
        this.timeoutMs = options.timeoutMs || 8000;
    }
    root(library) {
        if (library.config.type === 'local') return library.provider.getBasePath();
        if (['http', 'https'].includes(library.config.type)) return library.config.rootPath || '';
        return '';
    }
    async mappings(library) {
        const root = this.root(library);
        if (!root) return { mappings: [], truncated: false };
        if (library.config.type === 'local') return { mappings: [{ realRoot: await fs.realpath(root), webPrefix: '' }], truncated: false };
        return collectMappings(root);
    }
    async indexAction(id, action) {
        const library = this.manager.getLibrary(id);
        if (!library) throw new Error('媒体库不存在');
        const root = this.root(library);
        if (!root) throw new Error('此库没有可用于索引的本地根目录');
        if (action === 'refresh') return this.index.refresh(id, root);
        if (action === 'cancel') return this.index.cancel(id);
        if (action !== 'status') throw new Error('未知媒体索引操作');
        return this.index.persistedStatus ? this.index.persistedStatus(id, root) : this.index.status(id);
    }
    async search(id, keyword, options = {}) {
        const library = this.manager.getLibrary(id);
        if (!library) throw new Error('媒体库不存在');
        if (typeof keyword !== 'string' || !keyword.trim() || keyword.length > 256 || keyword.includes('\0')) throw new Error('请输入1至256字的搜索词');
        const limit = Math.min(200, Math.max(1, Number(options.limit) || 50));
        const controller = new AbortController();
        const abort = () => controller.abort();
        options.signal?.addEventListener('abort', abort, { once: true });
        if (options.signal?.aborted) controller.abort();
        const timer = setTimeout(abort, this.timeoutMs);
        const state = { items: [], seen: new Set(), candidates: 0, examined: 0, limit, keyword: keyword.trim().toLocaleLowerCase(),
            signal: controller.signal, truncated: false, warnings: [], method: 'directories', deadline: Date.now() + this.timeoutMs };
        try {
            let mapped = { mappings: [] };
            try { mapped = await this.mappings(library); } catch (error) { state.warnings.push(error.message); }
            let complete = false;
            if (mapped.mappings.length) {
                try {
                    const result = await this.index.query(mapped.mappings, state.keyword, state.signal);
                    complete = result.complete;
                    state.truncated ||= result.truncated || mapped.truncated;
                    state.method = 'locate';
                    for (const absolute of result.paths) {
                        if (!this.available(state)) break;
                        if (!path.basename(absolute).toLocaleLowerCase().includes(state.keyword)) continue;
                        for (const mapping of mapped.mappings) {
                            if (!inside(mapping.realRoot, absolute)) continue;
                            const relative = path.relative(mapping.realRoot, absolute).split(path.sep).join('/');
                            await this.add(library, `${mapping.webPrefix}/${relative}`, state);
                            if (!this.available(state)) break;
                        }
                    }
                } catch (error) { if (!state.signal.aborted) state.warnings.push(`索引暂不可用：${error.message}`); }
            }
            if (this.available(state) && (!state.items.length || !complete)) {
                state.method = state.method === 'locate' ? 'locate+scan' : 'scan';
                if (mapped.mappings.length) await this.scanFiles(library, state);
                else await this.scanProvider(library, state);
            }
            if (options.signal?.aborted) throw new Error('搜索已取消');
            if (state.signal.aborted) { state.truncated = true; state.warnings.push('达到搜索时间上限'); }
            return { items: state.items, method: state.method, truncated: state.truncated, warnings: state.warnings,
                index: this.root(library) && this.index.persistedStatus
                    ? await this.index.persistedStatus(id, this.root(library), mapped.mappings.length ? mapped.mappings : undefined) : this.index.status(id) };
        } finally { clearTimeout(timer); options.signal?.removeEventListener('abort', abort); }
    }
    available(state) {
        if (state.signal.aborted || state.examined >= this.scanBudget || state.candidates >= state.limit * 8 || state.items.length >= state.limit) {
            state.truncated = true; return false;
        }
        return true;
    }
    async add(library, relative, state) {
        if (!this.available(state) || state.seen.has(relative) || !path.posix.basename(relative).toLocaleLowerCase().includes(state.keyword)) return;
        state.seen.add(relative); state.candidates++;
        try {
            if (library.config.type === 'local' && relative.split('/').some(part => part.startsWith('.'))) return;
            if (this.root(library) && !(await fs.stat(path.join(this.root(library), relative))).isFile()) return;
            let item;
            if (['http', 'https'].includes(library.config.type)) {
                const info = await library.provider._fetchHead(library.provider._buildUrl(relative).replace(/\/$/, ''), state.signal);
                if (!info) return;
                const name = path.posix.basename(relative), mediaType = library.provider.detectMediaType(name);
                item = { name, path: relative, type: 'file', mediaType, ...info,
                    ...(mediaType === 'text' ? { format: library.provider.detectTextFormat(name) } : {}), url: library.provider.getPublicUrl(relative) };
            } else item = await library.provider.getFile(relative);
            if (item?.type === 'file') state.items.push({ ...item, libraryId: library.config.id });
        } catch { /* 索引可能含已删除文件；单项失效不阻断其他媒体。 */ }
    }
    async scanFiles(library, state) {
        const queue = [{ absolute: this.root(library), relative: '', ancestors: [] }];
        while (queue.length && this.available(state)) {
            const current = queue.shift();
            try {
                const real = await fs.realpath(current.absolute);
                if (current.ancestors.includes(real)) continue;
                const ancestors = [...current.ancestors, real];
                const entries = await fs.readdir(current.absolute, { withFileTypes: true });
                for (const entry of entries) {
                    if (!this.available(state)) break;
                    state.examined++;
                    const absolute = path.join(current.absolute, entry.name), relative = `${current.relative}/${entry.name}`;
                    const stat = entry.isSymbolicLink() ? await fs.stat(absolute).catch(() => null) : entry;
                    if (stat?.isDirectory()) { if (!['.git', '.hg', '.svn'].includes(entry.name)) queue.push({ absolute, relative, ancestors }); continue; }
                    if (stat?.isFile() && entry.name.toLocaleLowerCase().includes(state.keyword)) await this.add(library, relative, state);
                }
            } catch { /* 无权访问的目录保持与原目录浏览一致的局部失败语义。 */ }
        }
    }
    async scanProvider(library, state) {
        const queue = ['/'], visited = new Set();
        while (queue.length && this.available(state)) {
            const directory = queue.shift();
            if (visited.has(directory)) continue;
            visited.add(directory);
            try {
                let timer;
                const items = await Promise.race([library.provider.list(directory, { signal: state.signal }), new Promise((_, reject) => {
                    timer = setTimeout(() => reject(new Error('目录搜索超时')), Math.max(1, state.deadline - Date.now()));
                })]).finally(() => clearTimeout(timer));
                for (const item of items) {
                    if (!this.available(state)) break;
                    state.examined++;
                    if (item.type === 'folder') { queue.push(item.path); continue; }
                    if (item.type === 'file' && item.name.toLocaleLowerCase().includes(state.keyword) && !state.seen.has(item.path)) {
                        state.seen.add(item.path); state.items.push({ ...item, libraryId: library.config.id });
                    }
                }
            } catch (error) { if (state.warnings.length < 3) state.warnings.push(error.message); }
        }
    }
}
module.exports = { MediaLibrarySearch };
