'use strict';
// 自测伪代码：docs/spec/server-llm-media-search.md自测章节。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { MediaLibraryManager, HttpProvider } = require('../src/apps/web-mediacenter/modules/media/media-library-app-service');
const { MediaLibraryIndex, collectMappings, inside } = require('../src/apps/web-mediacenter/modules/media/media-library-index');

async function fixture(t, options = {}) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'media-search-'));
    const root = path.join(directory, 'web'), target = path.join(directory, 'real');
    await fs.mkdir(root); await fs.mkdir(target);
    await fs.symlink(target, path.join(root, 'mnt'));
    await fs.symlink(root, path.join(root, 'loop'));
    const manager = new MediaLibraryManager({ configPath: path.join(directory, 'libraries.json'), searchOptions: options });
    const server = http.createServer(async (req, res) => {
        try {
            if (req.url === '/') { res.end('<html></html>'); return; }
            const relative = decodeURIComponent(new URL(req.url, 'http://local').pathname);
            if (relative.startsWith('/down/')) { res.writeHead(403); res.end(); return; }
            const stat = await fs.stat(path.join(root, relative));
            if (!stat.isFile()) { res.end('<html></html>'); return; }
            res.setHeader('Content-Length', stat.size); res.end(req.method === 'HEAD' ? '' : await fs.readFile(path.join(root, relative)));
        } catch { res.writeHead(404); res.end(); }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${server.address().port}`;
    t.after(async () => {
        for (const library of manager.libraries.values()) await library.provider.disconnect();
        await new Promise(resolve => server.close(resolve));
        await fs.rm(directory, { recursive: true, force: true });
    });
    return { directory, root, target, manager, url };
}
const fakeIndex = paths => ({ async query() { return { paths, truncated: false, complete: true }; }, status() { return { state: 'ready' }; }, cancel() {} });

test('Apache符号链接反向映射、中文及#?%文件名，排除兄弟目录/断链/目录候选', async t => {
    const files = [], f = await fixture(t, { index: fakeIndex(files) });
    const name = '电影 测试#?%\'a.mp4', absolute = path.join(f.target, name);
    await fs.writeFile(absolute, 'media');
    await fs.mkdir(path.join(f.target, '电影目录'));
    const sibling = `${f.target}-other`; await fs.mkdir(sibling); await fs.writeFile(path.join(sibling, name), 'outside');
    files.push(absolute, path.join(sibling, name), path.join(f.target, '电影不存在.mp4'), path.join(f.target, '电影目录'));
    await f.manager.addLibraryFromConfig({ id: 'http', type: 'http', name: 'site', url: f.url, rootPath: f.root });
    const result = await f.manager.search('http', '电影');
    assert.equal(result.method, 'locate'); assert.equal(result.items.length, 1);
    assert.equal(result.items[0].path, `/mnt/${name}`); assert.equal(result.items[0].size, 5);
    const provider = f.manager.getLibrary('http').provider;
    assert.equal(decodeURIComponent(new URL(provider._buildUrl(result.items[0].path)).pathname), `/mnt/${name}/`);
    const record = JSON.parse(await fs.readFile(f.manager.configPath)); assert.equal(record.libraries[0].rootPath, f.root);
    assert.equal(f.manager.listLibraries()[0].rootPath, f.root);
});

test('HTTP403候选不作为可播放结果，空索引有界遍历且符号链接环终止', async t => {
    const f = await fixture(t, { index: fakeIndex([]), scanBudget: 100 });
    await fs.symlink(f.target, path.join(f.root, 'down'));
    await fs.writeFile(path.join(f.target, 'hello.mp4'), 'hello');
    await f.manager.addLibraryFromConfig({ id: 'http', type: 'http', name: 'site', url: f.url, rootPath: f.root });
    const result = await f.manager.search('http', 'hello');
    assert.equal(result.method, 'locate+scan'); assert.deepEqual(result.items.map(v => v.path), ['/mnt/hello.mp4']);
    const mappings = await collectMappings(f.root);
    assert.equal(mappings.mappings.some(v => v.webPrefix === '/loop'), false);
    assert.equal(mappings.mappings.some(v => v.webPrefix === '/mnt'), true);
    assert.equal(inside(f.target, `${f.target}-other/hello.mp4`), false);
});

test('locate缺失回退本地搜索，忽略隐藏文件；结果限额与取消有效', async t => {
    const f = await fixture(t, { index: { ...fakeIndex([]), query: async () => { throw new Error('ENOENT'); } }, scanBudget: 100 });
    await f.manager.addLibraryFromConfig({ id: 'local', type: 'local', name: 'local', path: f.target });
    for (const name of ['hello1.txt', 'hello2.txt', '.hello.txt']) await fs.writeFile(path.join(f.target, name), 'text');
    const result = await f.manager.search('local', 'HELLO', { limit: 1 });
    assert.equal(result.items.length, 1); assert.equal(result.truncated, true); assert.equal(result.items[0].mediaType, 'text');
    assert.match(result.warnings[0], /ENOENT/);
    const controller = new AbortController(); controller.abort();
    await assert.rejects(f.manager.search('local', 'hello', { signal: controller.signal }), /取消/);
    await assert.rejects(f.manager.search('local', ''), /搜索词/);
});

test('rootPath新增/编辑/清除持久化，非法值和保存失败不污染权威配置', async t => {
    let cancelled = 0;
    const f = await fixture(t, { index: { ...fakeIndex([]), cancel() { cancelled++; } } });
    await f.manager.addLibraryFromConfig({ id: 'http', type: 'http', name: 'site', url: f.url });
    assert.throws(() => f.manager.updateLibraryConfig('http', { rootPath: '../bad' }), /绝对/);
    f.manager.updateLibraryConfig('http', { rootPath: f.root });
    assert.equal(cancelled, 1); cancelled = 0;
    f.manager.updateLibraryConfig('http', { rootPath: f.root }); assert.equal(cancelled, 0);
    const save = f.manager.saveConfig; f.manager.saveConfig = () => { throw new Error('disk'); };
    assert.throws(() => f.manager.updateLibraryConfig('http', { rootPath: f.target }), /disk/);
    assert.equal(f.manager.getLibrary('http').config.rootPath, f.root);
    assert.equal(cancelled, 0, '保存失败不取消旧根目录正在进行的索引');
    f.manager.saveConfig = save; f.manager.updateLibraryConfig('http', { rootPath: '' });
    assert.equal(JSON.parse(await fs.readFile(f.manager.configPath)).libraries[0].rootPath, '');
});

test('独立updatedb数据库覆盖系统排除目录，失败保留旧库；实际locate能命中字面特殊符号', async t => {
    const f = await fixture(t);
    const root = path.join(f.directory, 'indexed'), directory = path.join(f.directory, 'db');
    await fs.mkdir(root); await fs.writeFile(path.join(root, 'exact [a]+#.txt'), 'test');
    const index = new MediaLibraryIndex({ directory });
    await index.refresh('test', root); await index.queue;
    assert.equal(index.status('test').state, 'ready', index.status('test').error);
    const result = await index.query([{ realRoot: root, webPrefix: '' }], '[a]+#');
    assert.deepEqual(result.paths, [path.join(root, 'exact [a]+#.txt')]); assert.equal(result.complete, true);
    const restarted = new MediaLibraryIndex({ directory });
    assert.equal((await restarted.persistedStatus('test', root)).state, 'ready');
    assert.equal((await index.persistedStatus('test', root, [{ realRoot: path.join(root, 'new-target') }])).state, 'not_built');
    const old = await fs.readFile(index.database(root));
    index.run = async () => { throw new Error('构建失败'); };
    await index.refresh('test', root); await index.queue;
    assert.equal(index.status('test').state, 'failed'); assert.deepEqual(await fs.readFile(index.database(root)), old);
    assert.equal((await fs.readdir(directory)).some(value => value.endsWith('.tmp')), false);
});

test('独立索引取消只影响该任务，不替换旧库', async t => {
    const f = await fixture(t), directory = path.join(f.directory, 'cancel-db');
    let started;
    const running = new Promise(resolve => { started = resolve; });
    const index = new MediaLibraryIndex({ directory, run: async (_, args, { signal }) => {
        assert.equal(args[args.indexOf('--config-file') + 1], '/dev/null');
        assert.equal(args[args.indexOf('-U') + 1], f.target);
        started(); await new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('cancel')), { once: true }));
    } });
    await index.refresh('a', f.target); await running; index.cancel('a'); await index.queue;
    assert.equal(index.status('a').state, 'cancelled'); assert.equal((await fs.readdir(directory)).length, 0);
    await index.refresh('b', f.target); await index.close();
    assert.equal(index.status('b').state, 'cancelled');
    await assert.rejects(index.refresh('c', f.target), /关闭/);
});

test('无根目录HTTP遍历取消后中止在途HEAD且不继续补全整个目录', async t => {
    let heads = 0, opened;
    const started = new Promise(resolve => { opened = resolve; });
    const server = http.createServer((req, res) => {
        if (req.method === 'HEAD') { if (++heads === 6) opened(); return; }
        res.end(Array.from({ length: 100 }, (_, i) => `<a href="hello${i}.mp4">hello${i}.mp4</a>`).join(''));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => { server.closeAllConnections(); server.close(); });
    const provider = new HttpProvider({ id: 'h', url: `http://127.0.0.1:${server.address().port}` });
    const controller = new AbortController();
    const list = provider.list('/', { signal: controller.signal });
    const rejected = assert.rejects(list, /取消/);
    await started; controller.abort(); await rejected;
    assert.equal(heads, 6); assert.equal(provider.cache.size, 0);
});
