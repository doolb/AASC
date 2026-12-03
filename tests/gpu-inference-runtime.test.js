'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { verifyRuntime } = require('../src/external/gpu/runtime-manifest');
const { LlmGatewayService } = require('../src/apps/server/modules/llm/llm-gateway-service');
const { LlmRouter } = require('../src/apps/server/modules/llm/llm-router');

test('桌面默认优先GPU，显式手机目标仍使用手机', () => {
    const router = new LlmRouter({ preferredDisplayId: '@server-gpu' });
    router.registerDisplay('phone', { supported: true, ready: true, selectedModelId: 'model' });
    router.registerDisplay('@server-gpu', { supported: true, ready: true, selectedModelId: 'model', activeRequests: 1,
        engine: 'qwen-vulkan+vision-vulkan', backend: 'vulkan', device: 'hardware' });
    assert.equal(router.resolveTarget({ modelId: 'model' }).displayId, '@server-gpu');
    assert.equal(router.resolveTarget({ modelId: 'model', displayId: 'phone' }).displayId, 'phone');
    assert.equal(router.getDisplayStatus('@server-gpu').device, 'hardware');
});

test('正式资源拒绝损坏文件和跨平台运行库', () => {
    const directory = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'aasc-gpu-manifest-'));
    try {
        fs.mkdirSync(path.join(directory, 'bin'));
        const name = 'bin/aasc-asr-worker'; const data = Buffer.from('fixture');
        fs.writeFileSync(path.join(directory, name), data);
        const manifest = { schemaVersion: 1, platform: 'test-x64', files: [{ name, size: data.length,
            sha256: crypto.createHash('sha256').update(data).digest('hex') }] };
        fs.writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify(manifest));
        assert.equal(verifyRuntime(directory, 'asr', 'test-x64'), path.join(directory, name));
        assert.throws(() => verifyRuntime(directory, 'asr', 'other-arm64'), /平台无效/);
        fs.writeFileSync(path.join(directory, name), 'corrupt');
        assert.throws(() => verifyRuntime(directory, 'asr', 'test-x64'), /校验失败/);
    } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});
test('多个网关任务共享执行器，最后一个停止才释放，再启动能重建', () => {
    let starts = 0, stops = 0;
    const gateway = new LlmGatewayService({ startLocalExecutor: () => starts++, stopLocalExecutor: () => stops++ });
    gateway.acquireLocalExecutor(); gateway.acquireLocalExecutor(); assert.equal(starts, 1);
    gateway.releaseLocalExecutor(); assert.equal(stops, 0);
    gateway.releaseLocalExecutor(); gateway.releaseLocalExecutor(); assert.equal(stops, 1);
    gateway.acquireLocalExecutor(); assert.equal(starts, 2);
    gateway.releaseLocalExecutor(); assert.equal(stops, 2);
});
