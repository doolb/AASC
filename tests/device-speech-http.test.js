'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const express = require('express');
const multer = require('multer');
const { createAsrExecutorRouter } = require('../src/apps/server/modules/asr/asr-executor-router');

test('正式ASR HTTP处理器对服务端和设备使用同一multipart契约，关闭来源设备仍可上传', async () => {
    const app = express(); const received = [], processed = [];
    let serverReady = true, preference = 'server', deviceEnabled = true;
    const display = { ws: { readyState: 1 }, state: { capabilities: { voiceRecognition: true } } };
    const router = createAsrExecutorRouter({ displays: new Map([['b', display]]), enabled: () => deviceEnabled,
        prefer: () => preference, requiresVoiceprint: () => false,
        server: { ready: () => serverReady, recognize: async (audio, context) => { received.push({ kind: 'server', audio, context }); return { text: '你好，小爱。', asrElapsedMs: 13 }; } },
        executeDisplay: async (target, audio, context) => { received.push({ kind: target.id, audio, context }); return { text: '你好，小爱。', asrElapsedMs: 13 }; }
    });
    const source = fs.readFileSync('src/apps/server/boot/server-app.js', 'utf8');
    const start = source.indexOf("app.post('/api/asr/recognize', parseAsrUpload");
    const end = source.indexOf("app.get('/api/config',", start);
    vm.runInNewContext(source.slice(start, end), {
        app, AbortController, parseAsrUpload: multer({ storage: multer.memoryStorage() }).single('audio'),
        globalRecordingPaused: false, asrExecutorRouter: router,
        getAsrRequestContext: req => ({ displayId: req.body.displayId, manualVoiceInput: false }),
        resolveAsrSourceDisplayId: (req, context) => context.displayId,
        createLocalTextInputResponse: () => null, getAsrTimingPayload: value => ({ asrElapsedMs: value.asrElapsedMs, voiceprintElapsedMs: null }),
        normalizeAsrText: text => String(text || '').trim(), hasValidContent: text => !!text,
        processRecognizedAsrResultForDisplay: (id, result) => processed.push({ id, result }), log() {}, logError() {}, getClientIP: () => '127.0.0.1'
    });
    const listener = app.listen(0, '127.0.0.1'); await new Promise(resolve => listener.once('listening', resolve));
    const url = `http://127.0.0.1:${listener.address().port}/api/asr/recognize`;
    const recognize = async () => {
        const form = new FormData(); form.append('audio', new Blob([Buffer.from('同一音频')]), 'recording.wav'); form.append('displayId', 'a');
        const response = await fetch(url, { method: 'POST', body: form }); return { code: response.status, value: await response.json() };
    };
    try {
        const local = await recognize(); preference = 'display'; const remote = await recognize();
        assert.equal(local.code, 200); assert.equal(remote.code, 200);
        assert.equal(local.value.executorId, '@server-gpu'); assert.equal(remote.value.executorId, 'b');
        assert.equal(local.value.text, remote.value.text); assert.equal(local.value.asrElapsedMs, remote.value.asrElapsedMs);
        assert.ok(received.every(value => value.context.displayId === 'a' && value.audio.equals(Buffer.from('同一音频'))));
        assert.deepEqual(processed.map(value => value.id), ['a', 'a']);
        deviceEnabled = false; const fallback = await recognize(); assert.equal(fallback.value.executorId, '@server-gpu');
        serverReady = false; const unavailable = await recognize(); assert.equal(unavailable.code, 503);
        assert.match(unavailable.value.message, /没有已启用且就绪/);
    } finally { listener.closeAllConnections(); await new Promise(resolve => listener.close(resolve)); }
});
