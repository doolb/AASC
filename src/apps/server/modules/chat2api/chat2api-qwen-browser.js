'use strict';

const path = require('node:path');
const fs = require('node:fs/promises');
const { Readable } = require('node:stream');

const HOME = 'https://www.qianwen.com';
const CHAT = 'https://chat2.qianwen.com/api/v2/chat';
const LIMIT = 16 * 1024 * 1024;
const failure = (code, message, statusCode = 502) => Object.assign(new Error(message), { code, statusCode, publicMessage: message });
const loginRequired = () => failure('qwen_login_required', '千问网页登录已失效或与所选账号不一致，请重新登录并保存', 401);

// 只允许当前官网聊天接口。配置中的其他 URL 不能借用登录浏览器发送请求。
function chatUrl(value) {
  try {
    const url = new URL(value);
    return !url.username && !url.password && !url.hash && url.origin + url.pathname === CHAT;
  } catch { return false; }
}

async function pageTicket(page) {
  const cookies = await page.cookies(CHAT);
  const values = new Set(cookies.filter(item => item.name === 'tongyi_sso_ticket').map(item => item.value));
  return values.size === 1 ? [...values][0] : '';
}

// 用户主动发消息，捕获该次官网请求的有效正文。仅保留本次票据供保存前比较，不保留消息内容。
function observeQwenCompletion(page) {
  let latest = null;
  let closed = false;
  const start = request => {
    if (request.method() !== 'POST' || !chatUrl(request.url()) || request.frame() !== page.mainFrame()) return;
    latest = { request, ticket: pageTicket(page).catch(() => ''), verified: false };
  };
  const finish = async request => {
    const sample = latest;
    if (closed || !sample || sample.request !== request) return;
    try {
      const response = request.response();
      if (response?.status() !== 200 || Number(response.headers()['content-length']) > LIMIT) return;
      const body = await response.buffer();
      if (closed || body.length > LIMIT || !await sample.ticket) return;
      // 浏览器已解压。只解析正文，不执行媒体轮询或重复发送验证消息。
      const { verifyQwenChatBody } = require('./chat2api-provider-adapters');
      sample.verified = await verifyQwenChatBody(Readable.from([body]));
    } catch { /* 登录、验证码和中断响应均不能作为实聊验证依据。 */ }
  };
  page.on('request', start);
  page.on('requestfinished', finish);
  return {
    async verify(ticket) {
      const sample = latest;
      if (!ticket || !sample?.verified || await sample.ticket !== ticket || latest !== sample || closed) {
        throw failure('qwen_chat_unverified', '请在千问官网手动发一条消息，等完整回复后再点击完成登录并保存');
      }
    },
    async close() {
      closed = true;
      latest = null;
      page.off('request', start);
      page.off('requestfinished', finish);
    },
  };
}

// 与登录页共享默认浏览器上下文。使用独立标签，不改写 Cookie，也不将票据作为脚本参数。
async function* streamQwenPage({ port, account, prepared, signal, timeoutMs = 120000 }) {
  if (!chatUrl(prepared.url)) throw failure('qwen_invalid_endpoint', '千问网页聊天地址无效');
  let lease, page, closing, timedOut = false;
  // 消费方在两个数据块之间停止读取时也要释放租约，不能等到下一次迭代才解除登录互斥。
  const release = async () => {
    if (page) await page.close().catch(() => {});
    await lease?.release();
  };
  const cancel = () => { if (page) closing ||= release(); };
  const timer = setTimeout(() => { timedOut = true; cancel(); }, timeoutMs);
  signal?.addEventListener('abort', cancel, { once: true });
  const check = () => {
    if (signal?.aborted) throw failure('qwen_cancelled', '千问聊天已取消', 499);
    if (timedOut) throw failure('qwen_timeout', '千问网页聊天超时', 504);
  };
  try {
    check();
    lease = await port.openLogin({ providerId: 'qwen' });
    check();
    page = await lease.browser.newPage();
    check();
    await page.goto(HOME + '/', { waitUntil: 'domcontentloaded', timeout: 30000 });
    const ticket = account.credentials?.ticket || account.credentials?.tongyi_sso_ticket;
    if (new URL(page.url()).origin !== HOME || !ticket || await pageTicket(page) !== ticket) throw loginRequired();
    check();
    const response = await page.evaluateHandle(async (origin, url, data) => {
      if (location.origin !== origin) throw new Error('origin');
      return fetch(url, { method: 'POST', credentials: 'include', redirect: 'error',
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream, application/json' },
        body: JSON.stringify(data) });
    }, HOME, prepared.url, prepared.data);
    const status = await response.evaluate(value => value.status);
    if (status === 401) throw loginRequired();
    if (status === 403) throw failure('qwen_risk_control', '千问拒绝了聊天请求，请在官网检查登录和安全验证', 403);
    if (status !== 200) throw failure('qwen_http_error', '千问网页聊天请求失败，HTTP ' + status);
    const reader = await response.evaluateHandle(value => value.body.getReader());
    let total = 0;
    // 逐块拉取，慢消费者不会堆积无限制的浏览器回调。保留字节边界交由原 UTF-8 解码器处理。
    while (true) {
      check();
      const bytes = await reader.evaluate(async stream => {
        const part = await stream.read();
        if (part.done) return null;
        if (part.value.byteLength > 16 * 1024 * 1024) throw new Error('limit');
        return Array.from(part.value);
      });
      if (bytes === null) break;
      total += bytes.length;
      if (total > LIMIT) throw failure('qwen_response_limit', '千问网页回复过大');
      yield Buffer.from(bytes);
    }
  } catch (error) {
    check();
    if (error.publicMessage) throw error;
    if (error.code === 'qwen_browser_busy') throw failure(error.code, '千问登录或聊天正在进行，请稍后重试', 409);
    throw failure('qwen_browser_failed', '千问浏览器连接失败，请检查服务器浏览器及官网连接');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
    await (closing || release());
  }
}

function createQwenBrowserTransport({ port, rootDir }) {
  const active = new Set();
  let stopped = false;
  return {
    async available(account) {
      if (account.accountInfo?.browserChatVerifiedAt) return true;
      // 兼容升级前在同一受管目录完成登录的用户。纯手工部署没有受管目录，保留 HTTP 模式。
      return fs.stat(path.join(rootDir, 'browser-profiles', 'shared-browser-profile.json')).then(stat => stat.isFile(), () => false);
    },
    async *stream(options) {
      if (stopped) throw failure('qwen_stopped', '千问服务已停止', 503);
      const controller = new AbortController();
      active.add(controller);
      const abort = () => controller.abort();
      options.signal?.addEventListener('abort', abort, { once: true });
      if (options.signal?.aborted) abort();
      try { yield* streamQwenPage({ ...options, port, signal: controller.signal }); }
      finally { options.signal?.removeEventListener('abort', abort); active.delete(controller); }
    },
    stop() { stopped = true; for (const controller of active) controller.abort(); },
  };
}

module.exports = { createQwenBrowserTransport, observeQwenCompletion, streamQwenPage };
