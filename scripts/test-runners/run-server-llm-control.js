'use strict';
// 真正的HTTPS/AASC启停测试；对应docs/spec/server-llm-media-search.md，结束恢复原权威值。
const https = require('node:https');
const fs = require('node:fs/promises');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const WebSocket = require('ws');
const { colorPng } = require('./run-gpu-inference-host');
const { MODEL_ID } = require('../../src/apps/server/modules/llm/desktop-llm-executor');
const base = process.env.AASC_TEST_SERVER || 'https://127.0.0.1:8081';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(predicate, timeout = 90000) {
    const start = performance.now();
    while (performance.now() - start < timeout) { const value = await predicate(); if (value) return value; await pause(200); }
    throw new Error('正式LLM启停测试等待超时');
}
function request(route, body, onData) {
    return new Promise((resolve, reject) => {
        const req = https.request(new URL(route, base), { method: body ? 'POST' : 'GET', rejectUnauthorized: false,
            headers: { 'Content-Type': 'application/json', 'X-AASC-Display-Id': '@server-gpu' } }, res => {
            let raw = ''; res.setEncoding('utf8');
            res.on('data', value => { raw += value; onData?.(raw); });
            res.on('end', () => { try { resolve({ status: res.statusCode, data: onData ? raw : JSON.parse(raw) }); } catch (error) { reject(error); } });
            res.on('error', reject);
        });
        req.setTimeout(120000, () => req.destroy(new Error('LLM测试HTTP超时'))); req.on('error', reject);
        req.end(body ? JSON.stringify(body) : undefined);
    });
}
async function connect() {
    const url = new URL('/control', base); url.protocol = 'wss:';
    const ws = new WebSocket(url, { rejectUnauthorized: false }), messages = [];
    ws.on('message', raw => { const value = JSON.parse(raw); if (value.type === 'serverLlmConfig') messages.push(value); });
    await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
    await until(() => messages.length, 10000);
    return { ws, messages };
}
async function main() {
    const peers = [], results = []; let initial, first;
    const record = async (name, operation) => {
        const start = performance.now();
        try { const value = await operation(); const row = { name, ok: true, milliseconds: performance.now() - start, value }; results.push(row); console.log(JSON.stringify(row)); }
        catch (error) { results.push({ name, ok: false, error: error.message }); throw error; }
    };
    const configure = async enabled => {
        const requestId = randomUUID(); first.ws.send(JSON.stringify({ type: 'setServerLlmConfig', enabled, requestId }));
        const value = await until(() => first.messages.find(item => item.requestId === requestId), 10000);
        if (value.error) throw new Error(value.error); return value;
    };
    const ready = async enabled => {
        const value = await request('/v1/models'); assert.equal(value.status, 200, '需要已运行的llm-server任务');
        return value.data.data.find(item => item.id === MODEL_ID)?.metadata.readyDisplayIds.includes('@server-gpu') === enabled;
    };
    const payload = content => ({ model: MODEL_ID, messages: [{ role: 'user', content }], max_tokens: 64, enable_thinking: false });
    try {
        first = await connect(); peers.push(first); const second = await connect(); peers.push(second);
        initial = first.messages.at(-1).enabled;
        await record('双控制端关闭权威值与第三控制端重连', async () => {
            const value = await configure(false);
            await until(() => second.messages.some(item => item.requestId === value.requestId && item.enabled === false));
            const third = await connect(); peers.push(third); assert.equal(third.messages.at(-1).enabled, false);
            await until(() => ready(false)); return { enabled: false, peers: 3 };
        });
        await record('启用本机GPU并经同一Chat入口生成', async () => {
            await configure(true); await until(() => ready(true));
            const value = await request('/v1/chat/completions', payload('1+1等于几？只回答答案。'));
            assert.equal(value.status, 200); assert.match(value.data.choices[0].message.content, /2/); return value.data.choices[0].message.content;
        });
        await record('启用后的GPU视觉入口', async () => {
            const image = `data:image/png;base64,${colorPng(255, 0, 0).toString('base64')}`;
            const value = await request('/v1/responses', { model: MODEL_ID, enable_thinking: false, max_output_tokens: 64,
                input: [{ role: 'user', content: [{ type: 'input_image', image_url: image }, { type: 'input_text', text: '图片主要是什么颜色？只回答颜色。' }] }] });
            assert.equal(value.status, 200); assert.match(value.data.output_text, /红色/); return value.data.output_text;
        });
        await record('流式推理中关闭立即结束本机请求并撤销资格', async () => {
            let hasContent = false;
            const active = request('/v1/chat/completions', { ...payload('请详细解释太阳系各个行星的特点。'), stream: true, max_tokens: 512, enable_thinking: true }, raw => { if (raw.includes('"content":')) hasContent = true; });
            await until(() => hasContent); await configure(false);
            const result = await active; assert.match(result.data, /LLM_TARGET_UNAVAILABLE/);
            await until(() => ready(false));
            const denied = await request('/v1/chat/completions', payload('你好')); assert.equal(denied.status, 503);
            return { interrupted: true, nextStatus: denied.status };
        });
        await record('重新启用恢复同一模型后再次关闭', async () => {
            await configure(true); await until(() => ready(true));
            const value = await request('/v1/chat/completions', payload('1+1等于几？只回答答案。'));
            assert.equal(value.status, 200); assert.match(value.data.choices[0].message.content, /2/);
            await configure(false); await until(() => ready(false)); return { recovered: true, disabled: true };
        });
    } finally {
        if (initial !== undefined && first?.ws.readyState === 1) await configure(initial);
        for (const peer of peers) peer.ws.close();
        await fs.writeFile('build/server-llm-control-service-results.json', JSON.stringify({ date: new Date().toISOString(), results }, null, 2));
    }
}
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { main };
