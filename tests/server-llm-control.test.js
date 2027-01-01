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
    const context = { desktopLlmSupported: true, serverLlmConfig: { snapshot: () => ({}) }, config: { get: () => enabled },
        llmModelManifestService: { getModelDirectory: () => '/model' }, DESKTOP_GPU_MODEL_ID: 'm', LOCAL_GPU_ID: 'server-gpu',
        DesktopLlmExecutor: class { constructor(value) { emitters.push(value.emit); } start() { return Promise.resolve(); } },
        llmGatewayService: { handleDisplayMessage: (_, value) => received.push(value) },
        llmRouter: { getDisplayStatus: () => ({ ready: true }) }, broadcastToControls() {}, logError() {} };
    vm.createContext(context);
    vm.runInContext('let desktopLlmExecutor=null;let desktopLlmGeneration=0;' + source.slice(start, end) + ';startDesktopLlmExecutor();', context);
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
