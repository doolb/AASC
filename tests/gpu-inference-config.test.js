'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { defaults, normalize, validate, createGpuInferenceConfig } = require('../src/apps/server/modules/config/gpu-inference-config');
function harness() {
    const events = [], delivered = [], sent = [], saved = [];
    const control = { send: value => sent.push(JSON.parse(value)) };
    const displays = new Map(['a', 'b'].map(id => [id, { displayId: id, state: {}, ws: { readyState: 1 } }]));
    let failure = false;
    const service = createGpuInferenceConfig({
        config: { get: () => ({ asr: { backend: 'vulkan-mrt4-fp16', smooth: true } }) },
        displays, isControl: ws => ws === control,
        persist: (display, value) => { if (failure) throw new Error('保存失败'); saved.push({ id: display.displayId, value: structuredClone(value) }); return value; },
        sendToDisplay: (id, message) => delivered.push({ id, message }), broadcast: message => events.push(message)
    });
    return { service, displays, control, events, delivered, sent, saved, fail: () => { failure = true; } };
}
test('旧配置补齐设备启用及默认值，返回值互不共享', () => {
    assert.deepEqual(normalize(), { enabled: true, asr: { backend: 'opengl-mrt4-fp16', smooth: false }, voiceprint: { backend: 'opengl-mrt4-fp16', smooth: false } });
    const next = defaults(); next.asr.smooth = true; assert.equal(defaults().asr.smooth, false);
});
test('写入拒绝未知后端和伪布尔值', () => {
    for (const value of ['cpu', 'vulkan-compute', '', null]) { const data = defaults(); data.asr.backend = value; assert.throws(() => validate(data)); }
    for (const field of ['enabled', 'smooth']) { const data = defaults(); if (field === 'enabled') data.enabled = 'false'; else data.voiceprint.smooth = 'false'; assert.throws(() => validate(data)); }
});
test('历史全局参数只迁移一次，各设备独立持久化', () => {
    const h = harness(); h.displays.get('a').state.userCapabilities = { voiceRecognition: false };
    h.service.initialize('a'); h.service.initialize('b'); h.service.initialize('a');
    assert.equal(h.saved.length, 2); assert.equal(h.service.snapshot('a').config.enabled, false);
    assert.equal(h.service.snapshot('b').config.enabled, true);
    assert.equal(h.service.snapshot('b').config.asr.backend, 'vulkan-mrt4-fp16');
    h.displays.get('a').state.gpuInference.asr.smooth = false;
    assert.equal(h.service.snapshot('b').config.asr.smooth, true);
});
test('修改A只下发A、广播控制端权威值，重连快照保留B配置', async () => {
    const h = harness(); h.service.initialize('a'); h.service.initialize('b');
    const previousB = h.service.snapshot('b').config; const next = defaults(); next.enabled = false;
    await h.service.handle({ type: 'setGpuInferenceConfig', displayId: 'a', config: next }, h.control);
    assert.deepEqual(h.delivered.map(value => value.id), ['a']); assert.deepEqual(h.events[0].config, next);
    assert.deepEqual(h.service.snapshot('b').config, previousB); assert.equal(h.service.isEnabled(h.displays.get('a')), false);
    await h.service.handle({ type: 'getGpuInferenceConfig' }, h.control);
    assert.equal(h.sent.at(-1).type, 'gpuInferenceConfigs'); assert.equal(h.sent.at(-1).devices.length, 2);
    assert.deepEqual(h.sent.at(-1).devices.find(value => value.displayId === 'a').config, next);
});
test('拒绝全局写入及非控制端，保存失败回传旧值', async () => {
    const h = harness(); h.service.initialize('a'); const previous = h.service.snapshot('a').config;
    await h.service.handle({ type: 'setGpuInferenceConfig', config: defaults() }, h.control);
    assert.equal(h.sent.at(-1).success, false); assert.match(h.sent.at(-1).error, /必须指定设备/);
    await h.service.handle({ type: 'setGpuInferenceConfig', displayId: 'a', config: defaults() }, h.displays.get('b').ws);
    assert.equal(h.delivered.length, 0);
    h.fail(); await h.service.handle({ type: 'setGpuInferenceConfig', displayId: 'a', config: defaults() }, h.control);
    assert.equal(h.sent.at(-1).success, false); assert.deepEqual(h.sent.at(-1).config, previous); assert.equal(h.events.length, 0);
});
test('重新启用清除历史人工关闭覆盖，实际就绪能力不伪造', () => {
    const h = harness(); const display = h.displays.get('a');
    display.state.userCapabilities = { voiceRecognition: false, mediaRendering: false };
    display.state.capabilities = { voiceRecognition: false };
    h.service.save('a', defaults());
    assert.equal(display.state.userCapabilities.voiceRecognition, undefined); assert.equal(display.state.userCapabilities.mediaRendering, false);
    assert.equal(display.state.capabilities.voiceRecognition, false);
});
