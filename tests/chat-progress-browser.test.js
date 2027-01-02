'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const puppeteer = require('puppeteer-core');
const root = path.resolve(__dirname, '../src/apps/web-mediacenter/ui/public');

test('两端灰色签名状态即时更新，正文不覆盖状态，完成/失败/清空收尾且隔离旧请求', async t => {
    const browser = await puppeteer.launch({ executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close()); const page = await browser.newPage(); const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setContent('<div id="chatMessages"></div><div id="display"></div>');
    for (const file of ['chat.js', 'display-chat.js', 'websocket.js']) await page.addScriptTag({ path: path.join(root, 'js', file) });
    await page.evaluate(() => {
        window.ChatMarkdown = { render: text => text }; window.showToast = () => {};
        Chat.requestContextUsage = () => {}; Chat.isLoading = true; Chat.activeRequestId = 'sign'; Chat.showStreamingMessage('早');
        DisplayChat.init({ root: document.getElementById('display'), send: () => true });
        DisplayChat.handleServerMessage({ type: 'chatInput', requestId: 'sign', mode: 'group', content: '早' });
        window.statusEvent = { type: 'chatStatus', requestId: 'sign', code: 'doubao_signature_refreshing', message: '正在重新获取豆包签名…' };
        WebSocketManager.handleMessage(statusEvent); DisplayChat.handleServerMessage(statusEvent);
    });
    assert.deepEqual(await page.$$eval('.chat-request-status', nodes => nodes.map(node => node.textContent)),
        ['正在重新获取豆包签名…', '正在重新获取豆包签名…']);
    await page.evaluate(() => {
        const ready = { ...statusEvent, message: '签名已更新，正在重试…' };
        WebSocketManager.handleMessage(ready); DisplayChat.handleServerMessage(ready);
        const text = { type: 'chatChunk', requestId: 'sign', chunk: '早上好。', message: '早上好。' };
        WebSocketManager.handleMessage(text); DisplayChat.handleServerMessage(text);
        const stale = { ...statusEvent, requestId: 'other', message: '错误请求不显示' };
        WebSocketManager.handleMessage(stale); DisplayChat.handleServerMessage(stale);
    });
    assert.equal(await page.$$eval('.chat-request-status', nodes => nodes.length), 2);
    assert.equal(await page.$eval('#streamingContent', node => node.textContent.includes('签名')), false);
    await page.evaluate(() => {
        const final = { type: 'chatResponse', requestId: 'sign', success: true, message: '早上好。', history: [] };
        WebSocketManager.handleMessage(final); DisplayChat.handleServerMessage(final);
        WebSocketManager.handleMessage(statusEvent); DisplayChat.handleServerMessage(statusEvent);
    });
    assert.equal(await page.$$eval('.chat-request-status', nodes => nodes.length), 0);
    await page.evaluate(() => {
        Chat.isLoading = true; Chat.activeRequestId = 'fail'; Chat.showStreamingMessage('早');
        DisplayChat.handleServerMessage({ type: 'chatInput', requestId: 'fail', content: '早' });
        const progress = { ...statusEvent, requestId: 'fail' };
        WebSocketManager.handleMessage(progress); DisplayChat.handleServerMessage(progress);
        const error = { type: 'chatResponse', requestId: 'fail', success: false, error: '签名获取失败' };
        WebSocketManager.handleMessage(error); DisplayChat.handleServerMessage(error);
        Chat.isLoading = true; Chat.activeRequestId = 'clear'; Chat.showStreamingMessage('早');
        WebSocketManager.handleMessage({ ...statusEvent, requestId: 'clear' });
        Chat.abandonStreamingReply(); Chat.handleStatus({ ...statusEvent, requestId: 'clear' });
    });
    assert.equal(await page.$$eval('.chat-request-status', nodes => nodes.length), 0);
    assert.deepEqual(errors, []);
});

test('历史 Think 保留英文双引号后的思考、换行和长文本，过滤会话后仍对应正确回复', async t => {
    const browser = await puppeteer.launch({ executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.setContent('<div id="chatMessages"></div><div id="chatThinkModal"><div id="chatThinkModalBody"></div></div>');
    for (const file of ['chat-markdown.js', 'chat.js']) await page.addScriptTag({ path: path.join(root, 'js', file) });
    const first = 'Let me analyze this question step by step:\n\n1. The user is asking "你多大了" (how old are you)\n'
        + '长文本 & 引号 '.repeat(150) + '\n"><i id="injected">尾部内容</i>';
    const second = "第二条 '单引号' & 中文";
    await page.evaluate((first, second) => {
        Chat.requestContextUsage = () => {};
        Chat.session.mode = 'group';
        Chat.history = [
            { role: 'assistant', mode: 'private', reasoning: '其他会话' },
            { role: 'assistant', content: '回答一', reasoning: first },
            { role: 'assistant', content: '无思考' },
            { role: 'assistant', content: '回答二', reasoning: second }
        ];
        Chat.renderHistory();
        Chat.renderHistory();
    }, first, second);
    assert.deepEqual(await page.$$eval('.chat-think-btn', buttons => buttons.map(b => b.dataset.reasoning)), [first, second]);
    await page.click('.chat-think-btn');
    const body = await page.$eval('#chatThinkModalBody', node => node.textContent);
    assert.ok(body.includes('"你多大了"') && body.includes('尾部内容'));
    assert.equal(await page.$('#injected'), null);
    await page.$$eval('.chat-think-btn', buttons => buttons[1].click());
    assert.equal(await page.$eval('#chatThinkModalBody', node => node.textContent.trim()), second);
});

test('控制端与显示端在正文外显示本地估速，终帧和控制端历史使用实测速率', async t => {
    const browser = await puppeteer.launch({ executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.setContent('<div id="chatMessages"></div><div id="display"></div>');
    for (const file of ['chat-inference-metrics.js', 'chat-markdown.js', 'chat.js', 'display-chat.js', 'websocket.js']) {
        await page.addScriptTag({ path: path.join(root, 'js', file) });
    }
    await page.evaluate(() => {
        Chat.requestContextUsage = () => {};
        Chat.session.mode = 'group';
        Chat.isLoading = true;
        Chat.activeRequestId = 'perf';
        Chat.showStreamingMessage('早');
        DisplayChat.init({ root: document.getElementById('display'), send: () => true });
        DisplayChat.handleServerMessage({ type: 'chatInput', requestId: 'perf', mode: 'group', content: '早' });
        const chunk = { type: 'chatChunk', requestId: 'perf', chunk: '早上好。', message: '早上好。',
            inferenceMetrics: { estimated: true, tokensPerSecond: 24, ttftMs: 250 } };
        WebSocketManager.handleMessage(chunk);
        DisplayChat.handleServerMessage(chunk);
    });
    const lines = () => page.$$eval('.chat-inference-metrics', nodes => nodes.map(n => n.textContent));
    assert.equal(await page.$eval('#streamingContent', node => node.textContent.includes('tok/s')), false);
    assert.deepEqual(await lines(), Array(2).fill('约 24 tok/s · 首字 250 ms'));
    await page.evaluate(() => {
        const inferenceMetrics = { final: true, tokensPerSecond: 32, inputTokens: 50, outputTokens: 16, ttftMs: 250, totalMs: 750 };
        const final = { type: 'chatResponse', requestId: 'perf', success: true, message: '早上好。', inferenceMetrics,
            history: [{ role: 'assistant', content: '早上好。', inferenceMetrics }] };
        WebSocketManager.handleMessage(final);
        DisplayChat.handleServerMessage(final);
        Chat.renderHistory();
    });
    assert.deepEqual(await lines(), Array(2).fill('32 tok/s · 首字 250 ms · 输入 50 · 输出 16 tokens · 总耗时 0.75 s'));
});
