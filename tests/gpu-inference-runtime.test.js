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
    const router = new LlmRouter({ preferredDisplayId: 'server-gpu' });
    router.registerDisplay('phone', { supported: true, ready: true, selectedModelId: 'model' });
    router.registerDisplay('server-gpu', { supported: true, ready: true, selectedModelId: 'model', activeRequests: 1,
        engine: 'qwen-vulkan+vision-vulkan', backend: 'vulkan', device: 'hardware' });
    assert.equal(router.resolveTarget({ modelId: 'model' }).displayId, 'server-gpu');
    assert.equal(router.resolveTarget({ modelId: 'model', displayId: 'phone' }).displayId, 'phone');
    assert.equal(router.getDisplayStatus('server-gpu').device, 'hardware');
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

test('LLM 网关支持 模型名(@设备名) 指定路由、/v1/models 分设备列出与离线报错', () => {
    const { LlmGatewayService, parseModelTarget } = require('../src/apps/server/modules/llm/llm-gateway-service');
    assert.deepEqual(parseModelTarget('qwen3.5(@server-gpu)'), { modelName: 'qwen3.5', displayId: 'server-gpu' });
    assert.deepEqual(parseModelTarget('qwen3.5(@display-1)'), { modelName: 'qwen3.5', displayId: 'display-1' });
    assert.deepEqual(parseModelTarget('qwen3.5'), { modelName: 'qwen3.5', displayId: null });
    assert.deepEqual(parseModelTarget('qwen3.5(@)'), { modelName: 'qwen3.5(@)', displayId: null });

    const router = new LlmRouter({ preferredDisplayId: 'server-gpu' });
    router.registerDisplay('server-gpu', { supported: true, ready: true, selectedModelId: 'model-a' });
    router.registerDisplay('display-phone', { supported: true, ready: true, selectedModelId: 'model-a' });
    router.registerDisplay('display-offline', { supported: true, ready: false, selectedModelId: 'model-a' });

    const sentMessages = [];
    const gateway = new LlmGatewayService({
        modelManifestService: {
            resolveModelId: (name) => (name === 'model-a' || name === 'alias-a' ? 'model-a' : null),
            createManifest: () => ({
                models: [{ modelId: 'model-a', displayName: 'Model A', engine: 'mnn', architecture: 'qwen', revision: '1', aliases: ['alias-a'], ready: true }]
            })
        },
        router,
        sendToDisplay: (displayId, message) => { sentMessages.push({ displayId, message }); return true; },
        getDefaultModelMappings: () => [{ externalModelName: 'gpt-4o', modelId: 'model-a' }]
    });

    const modelsResp = gateway.createModelsResponse();
    assert.deepEqual(modelsResp.data.map((m) => m.id), [
        'model-a',
        'model-a(@server-gpu)',
        'model-a(@display-phone)'
    ]);
    assert.equal(modelsResp.data[1].metadata.targetDisplayId, 'server-gpu');
    assert.equal(modelsResp.data[2].metadata.targetDisplayId, 'display-phone');

    // 模型名后缀优先于请求头，下发规范 modelId，响应保留原始 requestedModelId
    const reqPhone = gateway.validateRequest('chat.completions', {
        model: 'gpt-4o(@display-phone)',
        messages: [{ role: 'user', content: 'hi' }]
    }, { 'X-AASC-Display-Id': 'server-gpu' });
    assert.equal(reqPhone.modelId, 'model-a');
    assert.equal(reqPhone.displayId, 'display-phone');
    assert.equal(reqPhone.payload.model, 'model-a');
    assert.equal(reqPhone.requestedModelId, 'gpt-4o(@display-phone)');
    const startedPhone = gateway.startRequest(reqPhone);
    assert.equal(startedPhone.displayId, 'display-phone');
    assert.equal(sentMessages.at(-1).displayId, 'display-phone');
    assert.equal(sentMessages.at(-1).message.modelId, 'model-a');
    assert.equal(gateway.createChatResponse(reqPhone, { text: 'ok' }).model, 'gpt-4o(@display-phone)');
    gateway.handleDisplayMessage('display-phone', { type: 'llm.completed', requestId: reqPhone.requestId, text: 'ok' });

    // 指定 server-gpu
    const reqServer = gateway.validateRequest('chat.completions', {
        model: 'alias-a(@server-gpu)',
        messages: [{ role: 'user', content: 'hi' }]
    });
    assert.equal(reqServer.displayId, 'server-gpu');
    const startedServer = gateway.startRequest(reqServer);
    assert.equal(startedServer.displayId, 'server-gpu');
    gateway.handleDisplayMessage('server-gpu', { type: 'llm.completed', requestId: reqServer.requestId, text: 'ok' });

    // 指定未就绪设备直接报错，不静默切设备
    const reqOffline = gateway.validateRequest('chat.completions', {
        model: 'model-a(@display-offline)',
        messages: [{ role: 'user', content: 'hi' }]
    });
    assert.throws(() => gateway.startRequest(reqOffline), (err) => err.code === 'LLM_TARGET_UNAVAILABLE' && err.statusCode === 503);
});

test('PC GPU Qwen3.5 加载器兼容 MNN 3.6.1 新图(FusedRoPE/q_gate_proj)、FP16/FP32 scale 及 tokenizer 回退', () => {
    const root = path.resolve(__dirname, '..');
    const loaderH = fs.readFileSync(path.join(root, '3rd/mnn-llm-test/vk_llm/qwen35_loader.h'), 'utf8');
    const loaderCpp = fs.readFileSync(path.join(root, '3rd/mnn-llm-test/vk_llm/qwen35_loader.cpp'), 'utf8');
    const vkCpp = fs.readFileSync(path.join(root, '3rd/mnn-llm-test/vk_llm/qwen35_vk.cpp'), 'utf8');
    const workerCpp = fs.readFileSync(path.join(root, 'src/native/gpu-inference/llm-worker.cpp'), 'utf8');

    assert.match(loaderH, /bool alpha_fp16 = false;/);
    assert.match(loaderH, /Q4Linear q_gate_proj;/);
    assert.match(loaderH, /q4_f16_to_f32/);
    assert.match(loaderCpp, /scaleStorage/);
    assert.match(loaderCpp, /\/self_attn\/q_gate_proj\//);
    assert.match(loaderCpp, /type == "RoPE"/);
    assert.match(loaderCpp, /fused_qg_storage_/);
    assert.match(loaderCpp, /L\.q_norm\.size\(\) != FA_HEAD_DIM/);
    assert.match(vkCpp, /src\.q4_ptr\(/);
    assert.match(vkCpp, /src\.read_alpha\(/);
    assert.match(workerCpp, /resolveTokenizerPath/);
    assert.match(workerCpp, /tokenizer\.mtok/);
    assert.match(workerCpp, /tokenizer\.txt/);
    assert.match(vkCpp, /ensure_kv_capacity/);
    assert.match(vkCpp, /v3-nvidia-warp/);
    assert.match(vkCpp, /v2-intel-subgroup/);
    assert.doesNotMatch(vkCpp, /v3-uvec4/);
    assert.match(vkCpp, /spv_llm_topk/);
    assert.match(vkCpp, /spv_llm_logit_penalty/);
    assert.match(workerCpp, /131072/);
    assert.match(workerCpp, /sampleFromTopK/);
    assert.match(workerCpp, /loadSamplerConfig/);
});

test('桌面 GPU 执行器输出 token 预算对齐 Android 端（默认 4096，上限 131072）', async () => {
    const events = [];
    const received = [];
    const executor = new DesktopLlmExecutor({ modelDirectory: os.tmpdir(), emit: event => events.push(event) });
    try {
        executor.client.request = async payload => {
            received.push(payload);
            return { text: 'ok' };
        };
        await executor.execute({ requestId: 'tok-default', modelId: MODEL_ID, protocol: 'chat.completions',
            payload: { messages: [{ role: 'user', content: 'hi' }] } });
        assert.equal(received.at(-1).maxTokens, 4096);

        await executor.execute({ requestId: 'tok-large', modelId: MODEL_ID, protocol: 'chat.completions',
            payload: { max_tokens: 131072, messages: [{ role: 'user', content: 'hi' }] } });
        assert.equal(received.at(-1).maxTokens, 131072);

        await executor.execute({ requestId: 'tok-overflow', modelId: MODEL_ID, protocol: 'chat.completions',
            payload: { max_tokens: 131073, messages: [{ role: 'user', content: 'hi' }] } });
        assert.match(events.find(e => e.requestId === 'tok-overflow' && e.type === 'llm.error')?.error || '', /1到131072/);
    } finally {
        executor.destroy();
    }
});

test('Windows x64 只加载经过清单校验的 LLM exe，不需要 Linux 共享库', t => {
    const root = path.resolve('tmp/ai');
    fs.mkdirSync(root, { recursive: true });
    const directory = fs.mkdtempSync(path.join(root, 'win-llm-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const platform = 'win32-x64';
    const verify = () => verifyRuntime(directory, 'llm', platform);
    assert.throws(verify, /缺少 Windows/);
    const name = 'bin/aasc-llm-worker.exe';
    const exe = path.join(directory, name);
    fs.mkdirSync(path.dirname(exe));
    fs.writeFileSync(exe, 'MZ');
    const files = [{ name, size: 2, sha256: crypto.createHash('sha256').update('MZ').digest('hex') }];
    const save = () => fs.writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify({ schemaVersion: 1, platform, files }));
    save();
    assert.equal(verify(), exe);
    assert.throws(() => verifyRuntime(directory, 'asr', platform), /仅支持/);
    files.push({ name: '../outside' });
    save();
    assert.throws(verify, /路径无效/);
    files.pop();
    save();
    fs.writeFileSync(exe, 'XX');
    assert.throws(verify, /校验失败/);
});
