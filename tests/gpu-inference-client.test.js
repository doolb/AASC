'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { DesktopGpuClient } = require('../src/external/gpu/desktop-gpu-client');

function fakeClient({ device = 'Test hardware GPU', kernel, delay = 10, timeoutMs = 15000, maxQueueLength = 8 } = {}) {
    const code = `const readline=require('node:readline');readline.createInterface({input:process.stdin}).on('line',line=>{
        const data=JSON.parse(line);if(data.type==='init'){setTimeout(()=>process.stdout.write(JSON.stringify({type:'ready',device:${JSON.stringify(device)},kernel:${JSON.stringify(kernel)},backend:'test-gpu'})+'\\n'),30);return;}
        if(data.crash)process.exit(7);else setTimeout(()=>process.stdout.write(JSON.stringify({type:'result',id:data.id,text:data.text})+'\\n'),data.delay??${delay});});`;
    return new DesktopGpuClient({ kind: 'test', init: {}, executable: process.execPath, timeoutMs, maxQueueLength,
        spawnProcess: () => spawn(process.execPath, ['-e', code], { stdio: ['pipe', 'pipe', 'pipe'] }) });
}
test('真实ready前不报告可用，串行请求保持各自ID和结果', async () => {
    const client = fakeClient();
    try {
        assert.equal(client.isReady(), false);
        const results = await Promise.all([client.request({ text: 'a' }), client.request({ text: 'b' })]);
        assert.deepEqual(results.map(result => result.text), ['a', 'b']); assert.equal(client.isReady(), true);
    } finally { client.destroy(); }
});
test('软件Vulkan设备被拒绝，没有CPU兜底', async () => {
    const client = fakeClient({ device: 'llvmpipe software renderer' });
    try { await assert.rejects(client.request({ text: 'x' }), /硬件 GPU/); assert.equal(client.isReady(), false); }
    finally { client.destroy(); }
});
test('GPU队列有上限，退出不会遗留Promise', async () => {
    const client = fakeClient({ maxQueueLength: 1 });
    try {
        const first = client.request({ crash: true });
        await assert.rejects(client.request({ text: 'overflow' }), /队列已满/);
        await assert.rejects(first, /GPU 程序退出/);
        assert.equal(client.snapshot().activeRequests, 0);
    } finally { client.destroy(); }
});
test('取消在途请求后，其他排队请求重建GPU进程继续完成', async () => {
    const client = fakeClient();
    try {
        await client.start();
        const active = client.request({ delay: 5000 }, { id: 'active' });
        const queued = client.request({ text: 'retained' }, { id: 'queued' });
        const rejected = assert.rejects(active, /取消/);
        assert.equal(client.cancel('active'), true);
        await rejected; assert.equal((await queued).text, 'retained');
    } finally { client.destroy(); }
});
test('GPU请求超时会清理并可供下次重试', async () => {
    const client = fakeClient();
    try {
        await client.start();
        client.timeoutMs = 500;
        await assert.rejects(client.request({ delay: 5000 }), /超时/);
        client.timeoutMs = 15000;
        assert.equal((await client.request({ text: 'restarted' })).text, 'restarted');
    } finally { client.destroy(); }
});
test('初始化期间释放会立即结束启动Promise和排队任务', async () => {
    const client = fakeClient();
    const starting = assert.rejects(client.start(), /已停止/);
    client.destroy();
    await starting;
    assert.equal(client.child, null);
    assert.equal(client.snapshot().ready, false);
});

test('正式资源缺失时拒绝启动，不回到本机构建目录', async () => {
    const fs = require('node:fs'); const path = require('node:path'); const os = require('node:os');
    const root = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'aasc-missing-gpu-'));
    const previous = process.env.AASC_CODE_ROOT;
    let spawned = false;
    try {
        process.env.AASC_CODE_ROOT = root;
        const client = new DesktopGpuClient({ kind: process.platform === 'win32' ? 'llm' : 'asr', init: {}, spawnProcess: () => { spawned = true; } });
        await assert.rejects(client.start(), /manifest.json/);
        assert.equal(spawned, false); assert.equal(client.isReady(), false);
    } finally {
        if (previous === undefined) delete process.env.AASC_CODE_ROOT; else process.env.AASC_CODE_ROOT = previous;
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('GPU 客户端接收原生内核名与扩展诊断字段，进程停止后立即清空', async t => {
    const client = fakeClient({ device: 'NVIDIA P106-100', kernel: 'v3-nvidia-warp' });
    t.after(() => client.destroy());
    await client.start();
    assert.equal(client.snapshot().kernel, 'v3-nvidia-warp');
    client.stop();
    assert.equal(client.snapshot().kernel, undefined);
});
