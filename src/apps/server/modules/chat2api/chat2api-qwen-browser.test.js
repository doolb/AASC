'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createQwenBrowserTransport, observeQwenCompletion, streamQwenPage } = require('./chat2api-qwen-browser');
const { createChat2ApiProviderAdapters } = require('./chat2api-provider-adapters');
const { createDoubaoBrowserBridge } = require('./chat2api-doubao-browser-bridge');
const chrome = process.env.PUPPETEER_EXECUTABLE_PATH || '/usr/bin/chromium';
const home = 'https://www.qianwen.com';
const url = 'https://chat2.qianwen.com/api/v2/chat';
const account = { providerId: 'qwen', accountId: 'web', credentials: { ticket: 'test-ticket' },
  accountInfo: { browserChatVerifiedAt: new Date().toISOString() } };
const chat = { provider: { id: 'qwen', apiEndpoint: 'https://chat2.qianwen.com' }, account,
  request: { stream: true, model: 'aasc-qwen-flash', messages: [{ role: 'user', content: '你好' }] }, actualModel: 'tongyi-qwen38-flash-model' };
async function collect(stream) {
  let text = '';
  for await (const chunk of stream) text += chunk.choices[0].delta.content;
  return text;
}

test('真实 Chromium 模拟官网实聊后关闭登录页，聊天复用 Cookie、流式增量和账号约束', { skip: !fs.existsSync(chrome) }, async t => {
  const browser = await require('puppeteer-core').launch({ executablePath: chrome, headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  let calls = 0, releases = 0, direct = 0;
  const requests = [];
  const newPage = async () => {
    const page = await browser.newPage();
    await page.setRequestInterception(true);
    page.on('request', req => {
      const headers = { 'access-control-allow-origin': home, 'access-control-allow-credentials': 'true',
        'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'content-type' };
      if (req.url() === home + '/') return void req.respond({ status: 200, contentType: 'text/html', body: '<title>test</title>' });
      if (!req.url().startsWith(url)) return void req.abort();
      if (req.method() === 'OPTIONS') return void req.respond({ status: 204, headers });
      requests.push(req.postData());
      calls++;
      const frame = content => 'data: ' + JSON.stringify({ data: { messages: [{ mime_type: 'text/plain', content }] } }) + '\n\n';
      void req.respond({ status: 200, contentType: 'text/event-stream', headers, body: frame('你') + frame('你好！') });
    });
    return page;
  };
  const page = await newPage();
  await page.goto(home);
  await page.setCookie({ name: 'tongyi_sso_ticket', value: 'test-ticket', domain: '.qianwen.com', path: '/', secure: true, httpOnly: true });
  const observer = observeQwenCompletion(page);
  await assert.rejects(observer.verify('test-ticket'), /手动发/);
  await page.evaluate(async endpoint => (await fetch(endpoint, { method: 'POST', credentials: 'include', body: 'test' })).text(), url);
  for (let attempt = 0; attempt < 50; attempt++) {
    if (await observer.verify('test-ticket').then(() => true, () => false)) break;
    await new Promise(resolve => setTimeout(resolve, 30));
  }
  await observer.verify('test-ticket');
  await assert.rejects(observer.verify('different'), /手动发/);
  await observer.close();
  await page.close();
  const port = { openLogin: async () => ({ browser: { newPage }, release: async () => { releases++; } }) };
  const qwenBrowser = createQwenBrowserTransport({ port });
  const { qwen } = createChat2ApiProviderAdapters({ qwenBrowser, httpClient: { request: () => { direct++; throw Error('duplicate'); } } });
  assert.equal(await collect((await qwen(chat)).stream), '你好！');
  const result = await qwen({ ...chat, request: { ...chat.request, stream: false } });
  assert.equal(result.body.choices[0].message.content, '你好！');
  const wrong = await qwen({ ...chat, account: { ...account, credentials: { ticket: 'different' } } });
  await assert.rejects(collect(wrong.stream), error => error.code === 'qwen_login_required' && error.qwenAccountId === 'web');
  assert.equal(calls, 3);
  assert.equal(releases, 3);
  assert.equal(direct, 0);
  assert.equal(JSON.parse(requests[1]).model, chat.actualModel);
  assert.doesNotMatch(requests[1], /test-ticket/);
});

test('千问禁止借用浏览器访问非官网，取消时释放标签和租约', async () => {
  let opened = 0, closed = 0, released = 0;
  const controller = new AbortController();
  const page = { goto: async () => { controller.abort(); throw Error('closed'); }, close: async () => { closed++; } };
  const port = { openLogin: async () => { opened++; return { browser: { newPage: async () => page }, release: async () => { released++; } }; } };
  await assert.rejects(streamQwenPage({ port, account, prepared: { url: url + '/wrong' } }).next(), /地址无效/);
  assert.equal(opened, 0);
  await assert.rejects(streamQwenPage({ port, account, prepared: { url }, signal: controller.signal }).next(), /已取消/);
  assert.ok(closed > 0);
  assert.equal(released, 1);
});

test('千问登录与运行互斥，其他提供商登录不受影响', async () => {
  const bridge = createDoubaoBrowserBridge({ launcher: { open: async () => ({}), close: async () => {} } });
  const qwen = () => bridge.openLogin({ providerId: 'qwen' });
  const first = await qwen();
  await assert.rejects(qwen(), error => error.code === 'qwen_browser_busy');
  await (await bridge.openLogin({ providerId: 'glm' })).release();
  await first.release();
  await (await qwen()).release();
  await bridge.stop();
});

test('模型不可用时只发一次浏览器请求，不误触登录也不回退直连', async () => {
  let count = 0;
  const { qwen } = createChat2ApiProviderAdapters({
    httpClient: { request() { assert.fail('不应重发'); } },
    qwenBrowser: { available: async () => true, async *stream() {
      count++;
      yield '{"errorCode":"MODEL_NOT_FOUND","message":"test-secret"}';
    } },
  });
  await assert.rejects(collect((await qwen(chat)).stream), error =>
    error.code === 'qwen_model_unavailable' && !error.qwenAccountId && !error.message.includes('test-secret'));
  assert.equal(count, 1);
});
