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
const { DesktopLlmExecutor, MODEL_ID } = require('../src/apps/server/modules/llm/desktop-llm-executor');

test('图像临时目录默认位于稳定数据根，请求结束后清理', async () => {
    const root = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'aasc-gpu-images-'));
    const previousRoot = process.env.AASC_PROJECT_ROOT, previousTemporary = process.env.TMPDIR;
    let executor;
    try {
        process.env.AASC_PROJECT_ROOT = root; delete process.env.TMPDIR;
        const events = [];
        executor = new DesktopLlmExecutor({ modelDirectory: root, emit: event => events.push(event) });
        const bytes = Buffer.from('image-fixture');
        executor.client.request = async payload => {
            const file = /<img>(.*?)<\/img>/u.exec(payload.messages[0].content)[1];
            assert.ok(file.startsWith(path.join(root, 'tmp/gpu-inference/request-')));
            assert.deepEqual(fs.readFileSync(file), bytes);
            return { text: '图片已读取' };
        };
        await executor.execute({ requestId: 'image-temp', modelId: MODEL_ID, protocol: 'chat.completions',
            payload: { max_tokens: 1, messages: [{ role: 'user', content: [{ type: 'image_url',
                image_url: { url: `data:image/png;base64,${bytes.toString('base64')}` } }] }] } });
        assert.equal(events.find(event => event.type === 'llm.completed')?.text, '图片已读取');
        assert.deepEqual(fs.readdirSync(path.join(root, 'tmp/gpu-inference')), []);
    } finally {
        executor?.destroy();
        if (previousRoot === undefined) delete process.env.AASC_PROJECT_ROOT; else process.env.AASC_PROJECT_ROOT = previousRoot;
        if (previousTemporary === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = previousTemporary;
        fs.rmSync(root, { recursive: true, force: true });
    }
});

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
    const gateway = new LlmGatewayService({ localExecutorEnabled: true, startLocalExecutor: () => starts++, stopLocalExecutor: () => stops++ });
    gateway.acquireLocalExecutor(); gateway.acquireLocalExecutor(); assert.equal(starts, 1);
    gateway.releaseLocalExecutor(); assert.equal(stops, 0);
    gateway.releaseLocalExecutor(); gateway.releaseLocalExecutor(); assert.equal(stops, 1);
    gateway.acquireLocalExecutor(); assert.equal(starts, 2);
    gateway.releaseLocalExecutor(); assert.equal(stops, 2);
});

test('LLM 网关响应透出真实 usage（流式/非流式 Chat 与 Responses），缺失时不伪造', () => {
    const gateway = new LlmGatewayService({});
    const request = { requestId: 'req-usage-1', modelId: MODEL_ID, requestedModelId: MODEL_ID };
    const result = { text: '1+1=2', usage: { prompt_tokens: 25, completion_tokens: 64, total_tokens: 89 } };

    const chat = gateway.createChatResponse(request, result);
    assert.deepEqual(chat.usage, { prompt_tokens: 25, completion_tokens: 64, total_tokens: 89 });

    const usageChunk = gateway.createChatUsageChunk(request, result);
    assert.equal(usageChunk.object, 'chat.completion.chunk');
    assert.deepEqual(usageChunk.choices, []);
    assert.deepEqual(usageChunk.usage, { prompt_tokens: 25, completion_tokens: 64, total_tokens: 89 });

    const responses = gateway.createResponsesResponse(request, result);
    assert.deepEqual(responses.usage, { input_tokens: 25, output_tokens: 64, total_tokens: 89 });

    const emptyChat = gateway.createChatResponse(request, { text: 'ok' });
    assert.equal('usage' in emptyChat, false);
    assert.equal(gateway.createChatUsageChunk(request, { text: 'ok' }), null);
    assert.equal('usage' in gateway.createResponsesResponse(request, { text: 'ok' }), false);
});
