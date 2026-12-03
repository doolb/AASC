'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createAsrExecutorRouter, matchEmbedding } = require('../src/apps/server/modules/asr/asr-executor-router');
function harness() {
    const calls = [];
    const displays = new Map(['a', 'b'].map(id => [id, { ws: { readyState: 1 }, state: {
        gpuInference: { enabled: id === 'b' }, capabilities: { voiceRecognition: true, voiceprintAvailable: true, nativeAudioCapture: true },
        gpuInferenceStatus: { protocolVersion: 2, enabled: true, asr: { ready: true }, voiceprint: { ready: true } }
    } }]));
    let serverReady = true, preference = 'server';
    const router = createAsrExecutorRouter({ displays, enabled: display => display.state.gpuInference.enabled,
        prefer: () => preference, requiresVoiceprint: context => context.voiceprint === true,
        server: { ready: () => serverReady, recognize: async (audio, context) => { calls.push({ id: '@server-gpu', audio, context }); return { text: '你好', asrElapsedMs: 12 }; } },
        executeDisplay: async (target, audio, context) => { calls.push({ id: target.id, audio, context }); return { text: '你好', asrElapsedMs: 12 }; }
    });
    return { router, displays, calls, server: value => { serverReady = value; }, prefer: value => { preference = value; } };
}
test('同一请求可由服务端或其他设备执行，始终保留录音来源', async () => {
    const h = harness(); const audio = Buffer.from('相同音频'); const context = { displayId: 'a', voiceprint: true };
    const local = await h.router.recognize(audio, context); h.prefer('display');
    const remote = await h.router.recognize(audio, context);
    assert.equal(local.executorId, '@server-gpu'); assert.equal(remote.executorId, 'b'); assert.equal(remote.text, local.text);
    assert.ok(h.calls.every(call => call.context.displayId === 'a' && call.audio === audio));
});
test('关闭设备即便伪报ready也不能领取请求', () => {
    const h = harness(); h.prefer('display'); assert.equal(h.router.select({}).id, 'b');
    h.displays.get('b').state.gpuInference.enabled = false;
    assert.equal(h.router.select({}).id, '@server-gpu');
});
test('首选服务端未就绪可由设备执行，首选设备离线可用服务端', () => {
    const h = harness(); h.server(false); assert.equal(h.router.select({}).id, 'b');
    h.server(true); h.prefer('display'); h.displays.get('b').ws.readyState = 3;
    assert.equal(h.router.select({}).id, '@server-gpu');
});
test('排除旧APK、不满足声纹能力或真实引擎未就绪的设备', () => {
    const h = harness(); h.server(false); const b = h.displays.get('b');
    b.state.gpuInferenceStatus.protocolVersion = 1; assert.throws(() => h.router.select({}), /没有已启用/);
    b.state.gpuInferenceStatus.protocolVersion = 2; b.state.gpuInferenceStatus.voiceprint.ready = false;
    assert.throws(() => h.router.select({ voiceprint: true }), /没有已启用/);
    assert.equal(h.router.select({}).id, 'b'); b.state.gpuInferenceStatus.asr.ready = false;
    assert.throws(() => h.router.select({}), error => error.statusCode === 503);
});
test('已开始的执行器失败不向其他设备重播', async () => {
    let calls = 0;
    const router = createAsrExecutorRouter({ displays: new Map(), enabled: () => true, prefer: () => 'server', requiresVoiceprint: () => false,
        server: { ready: () => true, recognize: async () => { calls++; throw new Error('GPU断开'); } }, executeDisplay: () => assert.fail('不能重播') });
    await assert.rejects(router.recognize(Buffer.alloc(1)), /GPU断开/); assert.equal(calls, 1);
});
test('服务端匹配输出兼容说话人和阈值，空库或零向量不伪造匹配', () => {
    const result = matchEmbedding([1, 0], { z: [1, 0], x: [0, 1] }, 0.3);
    assert.equal(result.speaker, 'z'); assert.equal(result.similarityScore, 1);
    assert.equal(matchEmbedding([0, 0], { z: [1, 0] }, 0.3).speaker, null);
    assert.equal(matchEmbedding([1, 0], {}, 0.3).speaker, null);
});
