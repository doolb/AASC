'use strict';
const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const http = require('node:http');
const assert = require('node:assert/strict');
const WebSocket = require('ws');
const { colorPng } = require('./run-gpu-inference-host');
const { MODEL_ID } = require('../../src/apps/server/modules/llm/desktop-llm-executor');
const base = new URL(process.env.AASC_TEST_SERVER || 'https://127.0.0.1:8081');
const root = path.resolve(__dirname, '../..');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(predicate, maximum = 60000) {
    const start = performance.now();
    while (performance.now() - start < maximum) { const value = await predicate(); if (value) return value; await pause(100); }
    throw new Error('正式接口等待超时');
}
function request(route, payload, stream) {
    return new Promise((resolve, reject) => {
        const url = new URL(route, base); const body = payload ? JSON.stringify(payload) : null;
        const transport = url.protocol === 'https:' ? https : http;
        const req = transport.request(url, { method: body ? 'POST' : 'GET', rejectUnauthorized: false,
            headers: body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {} }, res => {
            res.setEncoding('utf8'); let data = '', partial = '', text = '';
            res.on('data', chunk => {
                data += chunk; if (!stream) return;
                partial += chunk;
                const lines = partial.split('\n'); partial = lines.pop();
                for (const line of lines) {
                    if (!line.startsWith('data: ') || line.slice(6).trim() === '[DONE]') continue;
                    try {
                        const event = JSON.parse(line.slice(6));
                        const value = event.choices?.[0]?.delta?.content || '';
                        text += value;
                        if (stream === 'cancel' && value) { req.destroy(); resolve({ cancelled: true, text }); }
                    } catch (error) { reject(error); req.destroy(); }
                }
            });
            res.on('end', () => {
                try { if (res.statusCode !== 200) throw new Error(`HTTP ${res.statusCode}: ${data.slice(0, 300)}`); resolve(stream ? { text } : JSON.parse(data)); }
                catch (error) { reject(error); }
            });
            res.on('error', reject);
        });
        req.setTimeout(180000, () => req.destroy(new Error('正式HTTP请求活动超时')));
        req.on('error', reject); req.end(body);
    });
}
async function configPeers() {
    const peers = [];
    const connect = async () => {
        const url = new URL('/control', base); url.protocol = base.protocol === 'https:' ? 'wss:' : 'ws:';
        const ws = new WebSocket(url, { rejectUnauthorized: false }); const messages = [];
        ws.on('message', value => { const data = JSON.parse(value); if (data.type === 'gpuInferenceConfig' || data.type === 'gpuInferenceConfigs') messages.push(data); });
        await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
        const peer = { ws, messages }; peers.push(peer); return peer;
    };
    try {
        const a = await connect(), b = await connect();
        await until(() => a.messages.length && b.messages.length);
        const selected = a.messages.at(-1).devices?.[0];
        assert.ok(selected, '需要在线设备以验证独立GPU配置');
        const { displayId, config } = selected;
        assert.deepEqual(config, b.messages.at(-1).devices.find(value => value.displayId === displayId).config);
        a.messages.length = 0; b.messages.length = 0;
        a.ws.send(JSON.stringify({ type: 'setGpuInferenceConfig', displayId, config }));
        await until(() => a.messages.some(value => value.success === true) && b.messages.some(value => value.success === true));
        assert.deepEqual(a.messages.at(-1).config, b.messages.at(-1).config);
        const c = await connect(); await until(() => c.messages.length); assert.deepEqual(c.messages.at(-1).devices.find(value => value.displayId === displayId).config, config);
        return config;
    } finally { peers.forEach(peer => peer.ws.close()); }
}
async function main() {
    const results = [];
    const record = async (name, operation) => {
        const started = performance.now();
        try { const value = await operation(); const row = { name, ok: true, milliseconds: performance.now() - started, value }; results.push(row); console.log(JSON.stringify(row)); }
        catch (error) { results.push({ name, ok: false, error: error.message }); console.error(name, error.message); }
    };
    const ready = async () => { const response = await request('/v1/models'); return response.data.find(model => model.id === MODEL_ID)?.metadata?.readyDisplayIds.includes('@server-gpu'); };
    await until(ready);
    await record('AASC双控制端权威配置与重连', configPeers);
    const payload = content => ({ model: MODEL_ID, messages: [{ role: 'user', content }], max_tokens: 64, enable_thinking: false });
    await record('正式Chat默认GPU中文', async () => {
        const result = await request('/v1/chat/completions', payload('1+1等于几？只回答答案。'));
        assert.match(result.choices[0].message.content, /2/); return result.choices[0].message.content;
    });
    const image = rgb => `data:image/png;base64,${colorPng(...rgb).toString('base64')}`;
    await record('正式Responses图片', async () => {
        const result = await request('/v1/responses', { model: MODEL_ID, enable_thinking: false, max_output_tokens: 64,
            input: [{ role: 'user', content: [{ type: 'input_image', image_url: image([255, 0, 0]) }, { type: 'input_text', text: '图片主要是什么颜色？只回答颜色。' }] }] });
        assert.match(result.output_text, /^红色[。\s]*$/); return result.output_text;
    });
    await record('正式Chat图片流式UTF8', async () => {
        const result = await request('/v1/chat/completions', { ...payload([{ type: 'image_url', image_url: { url: image([0, 0, 255]) } },
            { type: 'text', text: '图片主要是什么颜色？只回答颜色。' }]), stream: true }, true);
        assert.match(result.text, /^蓝色[。\s]*$/); assert.ok(!result.text.includes('\ufffd')); return result.text;
    });
    await record('正式流式取消后GPU重建与再生成', async () => {
        const cancelled = await request('/v1/chat/completions', { ...payload('请详细解释太阳系。'), max_tokens: 512, enable_thinking: true, stream: true }, 'cancel');
        assert.equal(cancelled.cancelled, true); await pause(1500); await until(ready);
        const next = await request('/v1/chat/completions', payload('1+1等于几？只回答答案。'));
        assert.match(next.choices[0].message.content, /2/); return { cancelled: true, next: next.choices[0].message.content };
    });
    await fs.promises.writeFile(path.join(root, 'build/gpu-inference-service-results.json'), JSON.stringify({ date: new Date().toISOString(), results }, null, 2));
    if (results.some(value => !value.ok)) throw new Error('正式服务接口验收未全部通过');
}
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { main };
