'use strict';
// 自测伪代码：docs/spec/server-llm-media-search.md自测章节。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createServerLlmConfig } = require('../src/apps/server/modules/config/server-llm-config');
const { LlmGatewayService } = require('../src/apps/server/modules/llm/llm-gateway-service');
const { LlmRouter } = require('../src/apps/server/modules/llm/llm-router');

test('正式服务端默认定义关闭本机LLM', () => {
    const config = require('../src/apps/server/modules/config/config-app-service');
    assert.equal(config.getConfig().constructor.defaults.llm.desktopGpuEnabled, false);
});

test('旧执行器晚到ready在关闭和重新启用后均不能覆盖新代次', () => {
    const source = fs.readFileSync('src/apps/server/boot/server-app.js', 'utf8');
    const start = source.indexOf('function startDesktopLlmExecutor()');
    const end = source.indexOf("const { createServerLlmConfig }", start);
    const emitters = [], received = []; let enabled = true;
    const context = { desktopLlmSupported: true, desktopModel: { status: { state: 'prepared' } }, serverLlmConfig: { snapshot: () => ({}) }, config: { get: () => enabled },
        llmModelManifestService: { getModelDirectory: () => '/model' }, DESKTOP_GPU_MODEL_ID: 'm', LOCAL_GPU_ID: 'server-gpu',
        DesktopLlmExecutor: class { constructor(value) { emitters.push(value.emit); } start() { return Promise.resolve(); } },
        llmGatewayService: { handleDisplayMessage: (_, value) => received.push(value) },
        llmRouter: { getDisplayStatus: () => ({ ready: true }) }, broadcastToControls() {}, logError() {} };
    vm.createContext(context);
    vm.runInContext('let desktopLlmExecutor=null;let desktopLlmGeneration=0;let desktopLlmStartError=null;' + source.slice(start, end) + ';startDesktopLlmExecutor();', context);
    enabled = false; emitters[0]({ type: 'llm.status', status: { ready: true } }); assert.equal(received.length, 0);
    enabled = true;
    vm.runInContext('desktopLlmGeneration++;desktopLlmExecutor=null;startDesktopLlmExecutor();', context);
    emitters[0]({ type: 'llm.status' }); assert.equal(received.length, 0);
    emitters[1]({ type: 'llm.status' }); assert.equal(received.length, 1);
});

test('LLM默认关闭、保存广播、多控制端重连及非法值/保存失败保持权威值', async () => {
    let stored, fail = false;
    const messages = [], changes = [], broadcasts = [];
    const ws = { send: value => messages.push(JSON.parse(value)) };
    const service = createServerLlmConfig({ config: { get: (_, fallback) => stored ?? fallback, set: (_, value) => { if (fail) return false; stored = value; return true; } },
        isControl: value => value === ws, changed: value => changes.push(value), broadcast: value => broadcasts.push(value) });
    assert.equal(service.snapshot().enabled, false);
    await service.handle({ type: 'setServerLlmConfig', enabled: 'false' }, ws);
    assert.equal(messages.at(-1).enabled, false); assert.match(messages.at(-1).error, /布尔/);
    await service.handle({ type: 'setServerLlmConfig', enabled: true }, ws);
    assert.equal(broadcasts.at(-1).enabled, true); assert.deepEqual(changes, [true]);
    await service.handle({ type: 'getServerLlmConfig' }, ws);
    assert.equal(messages.at(-1).enabled, true);
    fail = true; await service.handle({ type: 'setServerLlmConfig', enabled: false }, ws);
    assert.equal(messages.at(-1).enabled, true); assert.match(messages.at(-1).error, /保存失败/);
    await service.handle({ type: 'setServerLlmConfig', enabled: false }, { send() { throw new Error('不应响应显示端'); } });
    assert.equal(stored, true);
});

test('LLM禁用时保留使用计数；恢复只启动一个执行器，无网关不预热', () => {
    let starts = 0, stops = 0;
    const gateway = new LlmGatewayService({ startLocalExecutor: () => starts++, stopLocalExecutor: () => stops++ });
    gateway.acquireLocalExecutor(); gateway.acquireLocalExecutor(); assert.equal(starts, 0);
    gateway.setLocalExecutorEnabled(true); gateway.setLocalExecutorEnabled(true); assert.equal(starts, 1);
    gateway.setLocalExecutorEnabled(false); assert.equal(stops, 1);
    gateway.setLocalExecutorEnabled(true); assert.equal(starts, 2);
    gateway.releaseLocalExecutor(); gateway.releaseLocalExecutor(); assert.equal(stops, 2);
    gateway.setLocalExecutorEnabled(false); gateway.setLocalExecutorEnabled(true); assert.equal(starts, 2);
});

test('关闭只结束本机在途请求，下一请求仍可路由其他设备', async () => {
    const router = new LlmRouter({ preferredDisplayId: 'server-gpu' });
    for (const id of ['server-gpu', 'phone']) router.registerDisplay(id, { ready: true, supported: true, selectedModelId: 'model' });
    const sent = [];
    const gateway = new LlmGatewayService({ router, sendToDisplay: (id, message) => { sent.push({ id, message }); return true; } });
    const first = gateway.startRequest({ requestId: 'first', modelId: 'model', payload: {} });
    const failed = assert.rejects(first.promise, { code: 'LLM_TARGET_UNAVAILABLE' });
    gateway.handleDisplayDisconnect('server-gpu'); await failed;
    const second = gateway.startRequest({ requestId: 'second', modelId: 'model', payload: {} });
    assert.equal(sent.at(-1).id, 'phone');
    gateway.handleDisplayMessage('phone', { type: 'llm.completed', requestId: 'second', text: 'ok' });
    assert.equal((await second.promise).text, 'ok'); assert.equal(gateway.pending.size, 0);
});

test('控制页权威配置、错误回退与断线禁用，不把离线点击当作已保存', () => {
    const input = {}, status = {}, sent = [];
    const context = { window: { WebSocketManager: { ws: { readyState: 1 }, send: value => sent.push(value) } },
        document: { getElementById: id => id === 'serverLlmEnabledCheck' ? input : status } };
    vm.runInNewContext(fs.readFileSync('src/apps/web-mediacenter/ui/public/js/server-llm-settings.js', 'utf8'), context);
    const ui = context.window.ServerLlmSettings;
    ui.apply({ supported: true, enabled: false }); assert.equal(input.checked, false);
    input.checked = true; input.onchange(); assert.equal(sent[0].enabled, true); assert.equal(input.disabled, true);
    ui.apply({ supported: true, enabled: false, error: '保存失败' }); assert.equal(input.checked, false); assert.equal(input.disabled, false);
    context.window.WebSocketManager.ws.readyState = 3; input.checked = true; input.onchange();
    assert.equal(input.checked, false); assert.equal(input.disabled, true); assert.equal(sent.length, 1);
});

test('桌面 LLM 只允许 Linux/Windows x64，移动内嵌及旧配置不绕过限制', () => {
    const { supportsDesktopLlm } = require('../src/apps/server/modules/config/server-llm-config');
    for (const platform of ['win32', 'linux']) {
        assert.equal(supportsDesktopLlm({ platform, arch: 'x64' }, false), true);
        assert.equal(supportsDesktopLlm({ platform, arch: 'arm64' }, false), false);
        assert.equal(supportsDesktopLlm({ platform, arch: 'x64' }, true), false);
    }
    assert.equal(supportsDesktopLlm({ platform: 'darwin', arch: 'x64' }, false), false);
    assert.equal(createServerLlmConfig({ supported: false, config: { get: () => true } }).snapshot().enabled, false);
});

test('本机 LLM 重连显示型号、内存、后端或加载错误，关闭后清空', () => {
    const router = new LlmRouter();
    let enabled = true;
    const service = createServerLlmConfig({ config: { get: () => enabled }, getStatus: () => router.getDisplayStatus('server-gpu') });
    const context = { window: {} };
    vm.runInNewContext(fs.readFileSync('src/apps/web-mediacenter/ui/public/js/server-llm-settings.js', 'utf8'), context);
    const describe = () => context.window.ServerLlmSettings.describe(service.snapshot());
    router.updateDisplayStatus('server-gpu', { supported: true, ready: true, device: 'NVIDIA RTX', localMemoryMiB: 8192, backend: 'vulkan' });
    assert.match(describe(), /NVIDIA RTX.*8192 MiB.*vulkan/);
    router.updateDisplayStatus('server-gpu', { supported: true, ready: false, error: '驱动不可用' });
    assert.match(describe(), /驱动不可用/);
    router.unregisterDisplay('server-gpu');
    assert.match(describe(), /按需加载/);
    assert.equal(service.snapshot().device, undefined);
    enabled = false;
    assert.equal(service.snapshot().device, undefined);
    assert.match(describe(), /已关闭/);
});

test('Node min 空目录识别 Qwen 网关名，区分未知、缺缓存、下载和加载，保留可用的显示端', t => {
    const { MODEL_ID } = require('../src/apps/server/modules/llm/desktop-llm-executor');
    const { LlmModelManifestService } = require('../src/apps/server/modules/llm/llm-model-manifest-service');
    const root = fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'llm-empty-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const manifest = new LlmModelManifestService({ modelRoot: root, desktopModelId: MODEL_ID });
    const files = manifest.createManifest().models[0].files;
    assert.equal(files.length, 10);
    for (const file of files) {
        const remote = manifest.resolveRemoteDownload(MODEL_ID, file.name);
        assert.equal(remote.url, `https://c.aasc.us/mnt/aimodel/llm/${MODEL_ID}/heretic-20261205-fp32-mnn361/${file.name}`);
    }
    const router = new LlmRouter();
    let status;
    const gateway = new LlmGatewayService({ router, modelManifestService: manifest,
        getDefaultModelMappings: () => [{ externalModelName: 'qwen3.5-0.8b', modelId: MODEL_ID }],
        getLocalModelStatus: () => status });
    const request = (model = 'qwen3.5-0.8b') => gateway.validateRequest('responses', { model, input: 'hello', stream: true });
    assert.throws(() => request('typo'), { code: 'LLM_MODEL_UNKNOWN', statusCode: 400 });
    assert.throws(() => request(), { code: 'LLM_MODEL_NOT_READY', statusCode: 503 });
    status = { state: 'downloading', completedBytes: 2, totalBytes: 5, filename: 'model.mnn', attempt: 2 };
    assert.throws(() => request(), { code: 'LLM_MODEL_DOWNLOADING', message: /40%/ });
    const service = createServerLlmConfig({ config: { get: () => true }, getStatus: () => status });
    const context = { window: {} };
    vm.runInNewContext(fs.readFileSync('src/apps/web-mediacenter/ui/public/js/server-llm-settings.js', 'utf8'), context);
    const describe = () => context.window.ServerLlmSettings.describe(service.snapshot());
    assert.match(describe(), /下载模型.*40%.*model.mnn.*2\/3/);
    status = { state: 'download_failed', error: '校验失败' };
    assert.throws(() => request(), { code: 'LLM_MODEL_DOWNLOAD_FAILED' });
    assert.match(describe(), /校验失败.*重试/);
    router.registerDisplay('phone', { ready: true, supported: true, selectedModelId: MODEL_ID });
    const validated = request();
    assert.equal(validated.modelId, MODEL_ID);
    router.unregisterDisplay('phone');
    status = { state: 'loading' };
    assert.throws(() => gateway.startRequest(validated), { code: 'LLM_MODEL_LOADING' });
    status = { state: 'not_ready', error: '显卡驱动' };
    assert.throws(() => gateway.startRequest(validated), { code: 'LLM_MODEL_LOAD_FAILED', message: /显卡驱动/ });
    assert.throws(() => gateway.startRequest({ ...validated, displayId: 'phone' }), { code: 'LLM_TARGET_UNAVAILABLE' });
});

test('开启合并重复准备，关闭取消，快速关开隔离过期回调并支持失败重试', async () => {
    const { DesktopModelPreparation } = require('../src/apps/server/modules/llm/desktop-model-preparation');
    const states = [];
    let runs = 0;
    const model = new DesktopModelPreparation({ changed: value => states.push(value.state),
        prepare: async ({ signal, notify }) => {
            runs++;
            if (runs === 2) throw new Error('网络中断');
            if (runs !== 1) return;
            await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
            notify({ state: 'stale' });
        } });
    model.setEnabled(true);
    model.setEnabled(true);
    await Promise.resolve();
    assert.equal(runs, 1);
    model.setEnabled(false);
    assert.equal(model.status, null);
    model.setEnabled(true);
    await model.pending;
    assert.equal(model.status.error, '网络中断');
    model.setEnabled(true);
    await model.pending;
    assert.deepEqual(states, ['checking', 'checking', 'download_failed', 'checking', 'prepared']);
});

test('Windows 更新启动保留开关，空目录准备完成后为已运行网关加载一次 GPU', async t => {
    const path = require('node:path');
    const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'llm-boot-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const source = fs.readFileSync('src/apps/server/boot/server-app.js', 'utf8');
    const boot = source.slice(source.indexOf('const { supportsDesktopLlm }'), source.indexOf('const PLAYBACK_PROGRESS_PERSIST_INTERVAL_MS'));
    const { LlmModelManifestService } = require('../src/apps/server/modules/llm/llm-model-manifest-service');
    const { DesktopModelPreparation } = require('../src/apps/server/modules/llm/desktop-model-preparation');
    const { MODEL_ID } = require('../src/apps/server/modules/llm/desktop-llm-executor');
    const defaults = require('../src/apps/server/modules/config/config-app-service').getConfig().constructor.defaults.llm;
    const broadcasts = [];
    let starts = 0, stops = 0, bootReady;
    const context = { path, LlmModelManifestService, LlmGatewayService, LlmRouter,
        process: { platform: 'win32', arch: 'x64' }, ANDROID_NODE_POLICY: { enabled: false },
        RES_DIR: root, OFFLINE_NODE_MODE: false, log() {}, logError: assert.fail,
        config: { get(key, fallback) {
            if (key === 'llm.desktopGpuEnabled') return true;
            if (key === 'llm.defaultModelMappings') return defaults.defaultModelMappings;
            return fallback;
        } },
        setImmediate(fn) { bootReady = fn; },
        broadcastToControls: value => broadcasts.push(value),
        require(name) {
            if (name.endsWith('/desktop-model-preparation')) return { DesktopModelPreparation: class extends DesktopModelPreparation {
                constructor(opts) { super({ ...opts, prepare: async ({ notify }) => notify({ state: 'downloading' }) }); }
            } };
            if (name.endsWith('/desktop-llm-executor')) return { MODEL_ID, LOCAL_GPU_ID: 'server-gpu', DesktopLlmExecutor: class {
                constructor(opts) { this.emit = opts.emit; }
                async start() {
                    starts++;
                    this.emit({ type: 'llm.status', status: { ready: true, supported: true, selectedModelId: MODEL_ID, device: 'NVIDIA' } });
                }
                destroy() { stops++; }
            } };
            return require(path.resolve('src/apps/server/boot', name));
        } };
    vm.runInNewContext(boot + '\nthis.gateway = llmGatewayService; this.preparation = desktopModel;', context);
    context.gateway.acquireLocalExecutor();
    bootReady();
    assert.equal(starts, 0);
    const request = () => context.gateway.validateRequest('responses', { model: 'qwen3.5-0.8b', input: 'hello' });
    assert.throws(request, { code: 'LLM_MODEL_DOWNLOADING' });
    await context.preparation.pending;
    assert.equal(starts, 1);
    assert.equal(broadcasts.at(-1).device, 'NVIDIA');
    assert.equal(request().modelId, MODEL_ID);
    context.gateway.releaseLocalExecutor();
    assert.equal(stops, 1);
    assert.equal(broadcasts.at(-1).state, 'prepared');
});

test('服务端设置随实际内核切换、断线和重连更新，旧执行器不残留上次结果', async t => {
    const { DesktopLlmExecutor, LOCAL_GPU_ID } = require('../src/apps/server/modules/llm/desktop-llm-executor');
    const router = new LlmRouter();
    const gateway = new LlmGatewayService({ router });
    const executor = new DesktopLlmExecutor({ modelDirectory: '/model',
        emit: message => gateway.handleDisplayMessage(LOCAL_GPU_ID, message) });
    t.after(() => executor.destroy());
    const service = createServerLlmConfig({ config: { get: () => true }, isControl: () => true,
        getStatus: () => router.getDisplayStatus(LOCAL_GPU_ID) });
    const input = {}, status = {};
    const context = { window: {}, document: { getElementById: id => id === 'serverLlmEnabledCheck' ? input : status } };
    vm.runInNewContext(fs.readFileSync('src/apps/web-mediacenter/ui/public/js/server-llm-settings.js', 'utf8'), context);
    const ui = context.window.ServerLlmSettings;
    const ws = { send: value => ui.apply(JSON.parse(value)) };
    const refresh = () => service.handle({ type: 'getServerLlmConfig' }, ws);
    const ready = { ready: true, device: 'NVIDIA P106-100', backend: 'qwen-vulkan+vision-vulkan', localMemoryMiB: 6266 };
    for (const kernel of ['v2-intel-subgroup', 'v3-nvidia-warp']) {
        executor.client.emit('status', { ...ready, kernel });
        await refresh();
        assert.equal(status.textContent, '已就绪 · NVIDIA P106-100 · 设备本地内存 6266 MiB · qwen-vulkan+vision-vulkan · 内核 ' + kernel);
        ui.disconnect();
        assert.doesNotMatch(status.textContent, /内核/);
        await refresh();
        assert.ok(status.textContent.endsWith(kernel));
    }
    executor.client.emit('status', ready);
    await refresh();
    assert.match(status.textContent, /内核未上报$/);
    executor.client.emit('status', { ...ready, kernel: 'v3-nvidia-warp' });
    executor.client.emit('status', { ready: false });
    await refresh();
    assert.doesNotMatch(status.textContent, /内核/);
    assert.equal(service.snapshot().kernel, undefined);
});

test('内核选择与详细性能分析开关校验、持久化、重载通知及回退原因显示', async () => {
    const store = { 'llm.desktopGpuEnabled': true, 'llm.desktopGpuKernel': 'auto', 'llm.desktopGpuProfileEnabled': false };
    const calls = [];
    const broadcasts = [];
    const sent = [];
    const ws = { send: raw => sent.push(JSON.parse(raw)) };
    const router = new LlmRouter();
    router.updateDisplayStatus('server-gpu', {
        supported: true, ready: true, device: 'NVIDIA P106-100', backend: 'qwen-vulkan+vision-vulkan',
        localMemoryMiB: 6266, kernel: 'v2-intel-subgroup', requestedKernel: 'auto',
        fallbackReason: 'v3 管线失败已回退 v2', subgroupSize: 32, driverVersion: '536.67.0.0', vulkanVersion: '1.3.242'
    });
    const service = createServerLlmConfig({
        config: { get: (k, fb) => (k in store ? store[k] : fb), set: (k, v) => { store[k] = v; return true; } },
        isControl: client => client === ws,
        broadcast: value => broadcasts.push(value),
        changed: (enabled, meta) => calls.push({ enabled, meta }),
        getStatus: () => router.getDisplayStatus('server-gpu')
    });

    await service.handle({ type: 'setServerLlmConfig', kernelPreference: 'v4' }, ws);
    assert.match(sent.at(-1).error, /auto.*v2.*v3/);
    assert.equal(store['llm.desktopGpuKernel'], 'auto');

    await service.handle({ type: 'setServerLlmConfig', kernelPreference: 'v3', profileEnabled: true }, ws);
    assert.equal(store['llm.desktopGpuKernel'], 'v3');
    assert.equal(store['llm.desktopGpuProfileEnabled'], true);
    assert.equal(calls.at(-1).meta.reloadNeeded, true);
    assert.equal(broadcasts.at(-1).kernelPreference, 'v3');
    assert.equal(broadcasts.at(-1).profileEnabled, true);
    assert.equal(broadcasts.at(-1).fallbackReason, 'v3 管线失败已回退 v2');

    const detail = {};
    const status = {};
    const input = {};
    const select = {};
    const profileCheck = {};
    const elements = {
        serverLlmEnabledCheck: input,
        serverLlmKernelSelect: select,
        serverLlmProfileCheck: profileCheck,
        serverLlmConfigStatus: status,
        serverLlmRuntimeDetail: detail
    };
    const context = { window: { WebSocketManager: { ws: { readyState: 1 }, send() {} } },
        document: { getElementById: id => elements[id] || null } };
    vm.runInNewContext(fs.readFileSync('src/apps/web-mediacenter/ui/public/js/server-llm-settings.js', 'utf8'), context);
    context.window.ServerLlmSettings.apply(service.snapshot());
    assert.equal(select.value, 'v3');
    assert.equal(profileCheck.checked, true);
    assert.match(detail.textContent, /用户选择：v3 NVIDIA专用/);
    assert.match(detail.textContent, /实际加载：v2-intel-subgroup/);
    assert.match(detail.textContent, /回退原因：v3 管线失败已回退 v2/);
});
