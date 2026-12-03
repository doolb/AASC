'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { defaults, normalize, validate, createGpuInferenceConfig } = require('../src/apps/server/modules/config/gpu-inference-config');

test('缺失旧配置时两项GPU默认OpenGL且防卡顿关闭', () => {
    assert.deepEqual(normalize(), { asr: { backend: 'opengl-mrt4-fp16', smooth: false }, voiceprint: { backend: 'opengl-mrt4-fp16', smooth: false } });
    const next = defaults(); next.asr.smooth = true;
    assert.equal(defaults().asr.smooth, false);
});
test('保存严格拒绝未知后端和伪布尔值', () => {
    for (const value of ['cpu', 'vulkan-compute', '', null]) {
        const data = defaults(); data.asr.backend = value; assert.throws(() => validate(data));
    }
    const data = defaults(); data.voiceprint.smooth = 'false'; assert.throws(() => validate(data));
});
test('持久化后广播规范化值，重新连接返回同一权威快照', async () => {
    let stored; const events = []; const sent = [];
    const config = { get: () => stored, set: (_, value) => { stored = value; return true; } };
    const handler = createGpuInferenceConfig({ config, broadcast: data => events.push(data) });
    const next = defaults(); next.voiceprint.backend = 'vulkan-mrt4-fp16'; next.voiceprint.smooth = true;
    await handler.handle({ type: 'setGpuInferenceConfig', config: { ...next, unknown: true } }, { send: data => sent.push(JSON.parse(data)) });
    assert.deepEqual(stored, next); assert.deepEqual(events[0].config, next); assert.equal(events[0].type, 'gpuInferenceConfig');
    await handler.handle({ type: 'getGpuInferenceConfig' }, { send: data => sent.push(JSON.parse(data)) });
    assert.deepEqual(sent[0].config, next);
});
test('保存失败不广播虚假成功，回传原权威值', async () => {
    const previous = defaults(); const next = defaults(); next.asr.smooth = true;
    const sent = [];
    const handler = createGpuInferenceConfig({ config: { get: () => previous, set: () => false }, broadcast: () => assert.fail('不能广播成功') });
    await handler.handle({ type: 'setGpuInferenceConfig', config: next }, { send: data => sent.push(JSON.parse(data)) });
    assert.equal(sent[0].success, false); assert.deepEqual(sent[0].config, previous);
});
