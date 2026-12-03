'use strict';
// 真正的HTTPS/AASC与DeX验收；只临时切换选中设备和服务器ASR，finally恢复原权威值。
const fs = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const WebSocket = require('ws');
const exec = promisify(execFile);
const base = new URL(process.env.AASC_TEST_SERVER || 'https://127.0.0.1:8081');
const root = path.resolve(__dirname, '../..');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, timeout = 120000) {
    const start = Date.now();
    while (Date.now() - start < timeout) { const value = await check(); if (value) return value; await pause(200); }
    throw new Error('设备语音验收等待超时');
}
function request(route, value, contentType) {
    const body = value == null ? null : Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value));
    const url = new URL(route, base); const transport = url.protocol === 'https:' ? https : http;
    return new Promise((resolve, reject) => {
        const req = transport.request(url, { method: body ? 'POST' : 'GET', rejectUnauthorized: false,
            headers: body ? { 'Content-Type': contentType || 'application/json', 'Content-Length': body.length } : {} }, res => {
            const chunks = []; res.on('data', value => chunks.push(value));
            res.on('end', () => { try { resolve({ status: res.statusCode, data: JSON.parse(Buffer.concat(chunks).toString()) }); } catch (error) { reject(error); } });
            res.on('error', reject);
        });
        req.on('error', reject); req.setTimeout(180000, () => req.destroy(new Error('语音HTTP请求超时'))); req.end(body);
    });
}
async function connect() {
    const url = new URL('/control', base); url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(url, { rejectUnauthorized: false });
    const peer = { ws, configs: new Map(), statuses: new Map(), list: [], messages: [] };
    ws.on('message', value => {
        const data = JSON.parse(value); peer.messages.push(data);
        if (data.type === 'gpuInferenceConfigs') for (const entry of data.devices) peer.configs.set(entry.displayId, entry.config);
        if (data.type === 'gpuInferenceConfig' && data.displayId) peer.configs.set(data.displayId, data.config);
        if (data.type === 'gpuInferenceStatus') peer.statuses.set(data.displayId, data.status);
        if (data.type === 'displayList') { peer.list = data.list; for (const display of data.list) if (display.gpuInferenceStatus) peer.statuses.set(display.id, display.gpuInferenceStatus); }
    });
    await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
    await until(() => peer.list.length && peer.configs.size); return peer;
}
async function main() {
    const results = [], peers = [];
    const record = async (name, action) => {
        const start = performance.now();
        try { const value = await action(); const row = { name, ok: true, milliseconds: performance.now() - start, value }; results.push(row); console.log(JSON.stringify(row)); return value; }
        catch (error) { results.push({ name, ok: false, error: error.message }); throw error; }
    };
    let initialConfig, initialVoice, displayId, controller;
    const configure = async config => {
        controller.messages.length = 0;
        controller.ws.send(JSON.stringify({ type: 'setGpuInferenceConfig', displayId, config }));
        const reply = await until(() => controller.messages.find(value => value.type === 'gpuInferenceConfig' && value.displayId === displayId && value.success !== undefined));
        assert.equal(reply.success, true, reply.error); assert.deepEqual(reply.config, config);
        return reply;
    };
    const ready = () => until(() => {
        const status = controller.statuses.get(displayId);
        const display = controller.list.find(value => value.id === displayId);
        // 原生状态和服务端能力快照是两条消息；两者都到达才表示手机已进入可派单集合。
        return status?.enabled === true && status.asr?.ready === true && display?.capabilities?.voiceRecognition === true;
    });
    const off = () => until(() => {
        const status = controller.statuses.get(displayId); return status?.enabled === false && status.asr?.ready === false && status.voiceprint?.ready === false;
    });
    const serial = process.env.AASC_TEST_DEVICE || '192.168.1.6:5555';
    const adb = async args => (await exec('adb', ['-s', serial, ...args], { maxBuffer: 4 * 1024 * 1024 })).stdout;
    const modelSnapshot = () => adb(['exec-out', 'run-as', 'com.aasc.display', 'stat', '-c', '%n:%s:%Y',
        'files/models/sensevoice/model.int8.onnx', 'files/models/voiceprint/3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx']);
    try {
        controller = await connect(); peers.push(controller); const other = await connect(); peers.push(other);
        const display = await until(() => controller.list.find(value => value.id === process.env.AASC_TEST_DISPLAY_ID)
            || controller.list.find(value => value.capabilities?.nativeAudioCapture
                && controller.statuses.get(value.id)?.protocolVersion === 2));
        assert.ok(display, '需要在线的新版Android APK'); displayId = display.id;
        initialConfig = structuredClone(controller.configs.get(displayId));
        initialVoice = (await request('/api/config/serverVoice')).data;
        await request('/api/config/serverVoice', { asrEnabled: true });
        await until(async () => (await request('/api/asr/status')).data.gpu?.ready === true || (await request('/api/asr/status')).data.ready === true);
        await request('/api/config/asrDevice', { device: 'display' });
        await configure({ ...initialConfig, enabled: true }); await ready();
        const audio = await fs.readFile(path.join(root, 'res/models/sensevoice/test_wavs/你好，小爱.wav'));
        const recognize = async () => {
            const boundary = 'aasc-speech-test-boundary';
            const fields = { displayId, manualVoiceInput: 'true', textInputClient: 'true', localTextInputMode: 'active', localTextInputRequireVoiceprint: 'false' };
            const chunks = Object.entries(fields).map(([key, value]) => Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`));
            chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="audio"; filename="recording.wav"\r\nContent-Type: audio/wav\r\n\r\n`), audio, Buffer.from(`\r\n--${boundary}--\r\n`));
            const response = await request('/api/asr/recognize', Buffer.concat(chunks), `multipart/form-data; boundary=${boundary}`);
            assert.equal(response.status, 200, JSON.stringify(response.data)); assert.match(response.data.text || '', /小爱/);
            return response.data;
        };
        await record('统一HTTP接口由Android设备执行', async () => {
            const value = await recognize(); assert.equal(value.executorId, displayId); return value;
        });
        await record('设备独立应用Vulkan防卡顿并恢复原后端', async () => {
            const next = { enabled: true, asr: { backend: 'vulkan-mrt4-fp16', smooth: true }, voiceprint: { backend: 'vulkan-mrt4-fp16', smooth: true } };
            await configure(next);
            const applied = await until(() => {
                const status = controller.statuses.get(displayId);
                return status?.asr?.ready && ['asr', 'voiceprint'].every(kind => status[kind]?.backend === 'vulkan-mrt4-fp16' && status[kind]?.smooth === true) && status;
            });
            await ready();
            assert.equal(applied.llm.backend, 'cpu');
            const value = await recognize(); assert.equal(value.executorId, displayId);
            await configure({ ...initialConfig, enabled: true });
            await until(() => {
                const status = controller.statuses.get(displayId);
                return status?.asr?.ready && ['asr', 'voiceprint'].every(kind => status[kind]?.backend === initialConfig[kind].backend && status[kind]?.smooth === initialConfig[kind].smooth);
            });
            return { backend: applied.asr.backend, smooth: applied.asr.smooth, text: value.text, restored: true };
        });
        const beforeFiles = await modelSnapshot();
        await record('设备关闭、双控制端权威同步及重连', async () => {
            const disabled = { ...initialConfig, enabled: false }; await configure(disabled); await off();
            await until(() => other.configs.get(displayId)?.enabled === false);
            assert.deepEqual(other.configs.get(displayId), disabled);
            const third = await connect(); peers.push(third); assert.deepEqual(third.configs.get(displayId), disabled);
            assert.equal(controller.statuses.get(displayId).llm.backend, 'cpu'); return { displayId, disabled: true };
        });
        await record('来源设备关闭后同一HTTP接口改派服务端GPU', async () => {
            await until(async () => { const value = (await request('/api/asr/status')).data; return value.ready; });
            const value = await recognize(); assert.equal(value.executorId, '@server-gpu'); return value;
        });
        await record('DeX重启保持设备关闭且不重新准备模型', async () => {
            controller.statuses.delete(displayId);
            await adb(['shell', 'am', 'force-stop', 'com.aasc.display']);
            await adb(['shell', 'am', 'start', '-W', '--display', process.env.AASC_TEST_DISPLAY || '2', '-n', 'com.aasc.display/.MainActivity']);
            await off(); await pause(2000);
            assert.equal(await modelSnapshot(), beforeFiles); return { modelFilesUnchanged: true, status: controller.statuses.get(displayId) };
        });
        await record('重新启用复用缓存并恢复设备派单', async () => {
            await configure({ ...initialConfig, enabled: true }); await ready();
            const value = await recognize(); assert.equal(value.executorId, displayId); assert.equal(await modelSnapshot(), beforeFiles); return value;
        });
    } finally {
        try {
            if (controller && initialConfig) await configure(initialConfig);
            if (initialVoice) {
                await request('/api/config/serverVoice', { asrEnabled: initialVoice.asrEnabled });
                await request('/api/config/asrDevice', { device: initialVoice.asrDevice });
            }
        } catch (error) { results.push({ name: '恢复原配置', ok: false, error: error.message }); }
        peers.forEach(peer => peer.ws.close());
        await fs.writeFile(path.join(root, 'build/device-speech-service-results.json'), JSON.stringify({ date: new Date().toISOString(), displayId, results }, null, 2));
    }
    if (results.some(value => !value.ok)) throw new Error('设备级语音正式服务验收失败');
}
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { main };
