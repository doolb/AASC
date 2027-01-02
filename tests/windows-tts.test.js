'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const vm = require('node:vm');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { WindowsTts, supportsWindowsTts, installWindowsTts, sourceUrl } = require('../src/apps/server/modules/tts/windows-tts');
const files = require('../src/apps/server/modules/tts/windows-tts-files.json');
const task = require('../src/apps/server/modules/task-engine/builtin-tasks/tts-server');
const url = 'http://127.0.0.1:3001/api/tts';

async function temporaryRoot(t) {
    const dir = await fs.mkdtemp(path.resolve('tmp/ai/tts-test-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    return dir;
}

test('仅 Windows x64 桌面服务启用，清单包含程序、权重与全部语音前端文件', () => {
    const windows = { platform: 'win32', arch: 'x64' };
    assert.ok(supportsWindowsTts(windows, false));
    assert.ok(!supportsWindowsTts(windows, true));
    assert.ok(!supportsWindowsTts({ ...windows, arch: 'arm64' }, false));
    assert.ok(!supportsWindowsTts(process.platform === 'linux' ? process : { platform: 'linux', arch: 'x64' }, false));
    assert.deepEqual(files.files.map(f => f.name).sort(), [
        'tts-cpu.cjs', 'aasc_tts_worker.exe', 'manifest.json', 'weights.bin', '2052.INI',
        'MSTTSLocZhCN.dat', 'MSTTSLocEnUS.dat', 'ZhCN.address.dat', 'ZhCN.name.dat',
        'ZhCN.message.dat', 'ZhCN.mixlingual.dat', 'phones.txt', 'punc.txt'
    ].sort());
    for (const f of files.files) {
        assert.match(f.sha256, /^[0-9a-f]{64}$/);
        assert.ok(f.size > 0);
        assert.equal(new URL(sourceUrl(f, files.version)).origin, 'https://c.aasc.us');
    }
});

test('空目录安装、损坏重试、重启复用、同大小损坏修复、拒绝额外清单', async t => {
    const root = await temporaryRoot(t);
    const content = Buffer.from('AASC');
    const manifest = { version: 'test', files: ['worker.exe', 'model.bin'].map(name => ({
        name, size: content.length, sha256: crypto.createHash('sha256').update(content).digest('hex') })) };
    const calls = [], updates = [];
    let corrupt = 1;
    const prepare = () => installWindowsTts({ root, manifest, signal: new AbortController().signal, retryMs: 1,
        notify: state => updates.push(state), download: async (remote, file) => {
            calls.push(path.basename(file));
            await fs.writeFile(file, corrupt-- > 0 ? 'BAD!' : content);
        } });
    const folder = await prepare();
    assert.deepEqual(calls, ['worker.exe', 'worker.exe', 'model.bin']);
    assert.equal(updates.find(s => s.state === 'retrying').attempt, 2);
    assert.equal(updates.at(-1).completedBytes, 4);
    await prepare();
    assert.equal(calls.length, 3);
    const bad = path.join(folder, 'model.bin');
    await fs.writeFile(bad, 'fail');
    corrupt = 3;
    await assert.rejects(prepare, /model.bin.*SHA-256/);
    assert.equal(calls.length, 6);
    assert.equal(await fs.readFile(bad, 'utf8'), 'fail');
    await prepare();
    assert.equal(calls.length, 7);
    assert.deepEqual(await fs.readFile(bad), content);
    assert.ok(!(await fs.readdir(folder)).some(f => f.startsWith('.download-')));
    await fs.writeFile(path.join(folder, 'weights-manifest.json'), '{}');
    await assert.rejects(prepare, /额外权重清单/);
});

test('关闭时取消真实安装流程并回收半成品，快速关开仅启动新实例', async t => {
    const root = await temporaryRoot(t);
    let downloads = 0, stopped = 0;
    let started;
    const first = new Promise(resolve => { started = resolve; });
    const manager = new WindowsTts({ root, changed() {}, create: async () => ({
        start: async () => ({ port: 4321 }), pool: { hasNativeFrontend: () => true },
        close: async () => { stopped++; }
    }), install: opts => installWindowsTts({ ...opts, manifest: { version: 'v', files: [
        { name: 'model', size: 1, sha256: crypto.createHash('sha256').update('a').digest('hex') }
    ] }, download: async (remote, file, { signal }) => {
        await fs.writeFile(file, 'a');
        if (++downloads > 1) return;
        started();
        await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
        throw new Error('旧请求');
    } }) });
    t.after(() => manager.configure(false));
    const pending = manager.configure(true, url);
    assert.equal(manager.configure(true, url), pending);
    await first;
    assert.throws(() => manager.resolveUrl(), /未就绪/);
    manager.configure(false, url);
    await manager.configure(true, url);
    assert.equal(downloads, 2);
    assert.equal(manager.resolveUrl(), 'http://127.0.0.1:4321/api/tts');
    assert.deepEqual(await fs.readdir(path.join(root, 'windows-tts', 'v')), ['model']);
    await manager.configure(false, url);
    assert.equal(stopped, 1);
    assert.equal(manager.status.state, 'disabled');
});

test('外部服务保持原地址，旧 Wine 任务显式启动原生 CPU 并恢复，关闭后阻止任务绕过开关', async t => {
    const ports = [];
    const manager = new WindowsTts({ changed() {}, install: async () => 'dir',
        create: async (directory, port) => ({
            start: async () => { ports.push(port); return { port }; },
            close: async () => {}, pool: { hasNativeFrontend: () => true }
        }) });
    t.after(() => manager.configure(false));
    const context = { params: { engine: 'wine', port: 3214 }, startWindowsTtsTask: port => manager.startTask(port) };
    await manager.configure(false, url);
    await assert.rejects(task.run(context), /请先启用/);
    await manager.configure(true, 'https://example.org/api/tts');
    assert.equal(manager.resolveUrl(), undefined);
    const service = await task.run(context);
    assert.equal(manager.resolveUrl(), 'http://127.0.0.1:3214/api/tts');
    assert.deepEqual(ports, [3214]);
    await assert.rejects(task.run(context), /已在运行/);
    await service.stop();
    assert.equal(manager.status.state, 'external');
    assert.equal(manager.resolveUrl(), undefined);
});

test('下载和加载失败分别回显，重试不会把语音发往旧局域网地址', async t => {
    let count = 0;
    const manager = new WindowsTts({ changed() {}, install: async () => {
        if (!count++) throw new Error('下载失败');
    }, create: async () => { throw new Error('加载失败'); } });
    t.after(() => manager.configure(false));
    const legacy = 'http://192.168.1.16:3000/api/tts';
    await manager.configure(true, legacy);
    assert.throws(() => manager.resolveUrl(), /下载失败/);
    await manager.configure(true, legacy);
    assert.throws(() => manager.resolveUrl(), /加载失败/);
});

test('语音开关重连展示下载进度、重试次数和就绪信息', async () => {
    const status = {};
    const context = { window: {}, document: { addEventListener() {},
        getElementById: name => name === 'windowsTtsStatus' ? status : null } };
    vm.runInNewContext(await fs.readFile('src/apps/web-mediacenter/ui/public/js/voiceprint-panel.js', 'utf8'), context);
    const apply = windowsTts => context.window.VoiceprintPanel.applyServerVoiceConfig({ ttsEnabled: true, windowsTts });
    apply({ state: 'downloading', filename: 'a.dat', attempt: 2, completedBytes: 50, totalBytes: 100 });
    assert.match(status.textContent, /下载.*50%.*a.dat.*2\/3/);
    apply({ state: 'ready' });
    assert.match(status.textContent, /已就绪.*晓晓/);
    apply();
    assert.equal(status.hidden, true);
});
