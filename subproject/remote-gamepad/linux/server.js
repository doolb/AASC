'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { WebSocketServer, WebSocket } = require('ws');
const system = require('./x11');

const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']]
]);
const MAX_PAYLOAD = 8192;
const SESSION_TTL = 8 * 60 * 60 * 1000;
function digest(value) { return crypto.createHash('sha256').update(value, 'utf8').digest(); }
function sameOrigin(req) {
  if (!req.headers.origin) return true;
  try { const origin = new URL(req.headers.origin); return ['http:', 'https:'].includes(origin.protocol) && origin.host === req.headers.host; }
  catch { return false; }
}
function createServer({ token, backend = system }) {
  if (typeof token !== 'string' || token.length < 16) throw new Error('请通过 AASC_REMOTE_TOKEN 设置至少 16 个字符的访问令牌');
  const expected = digest(token);
  const sessions = new Map();
  const attempts = new Map();
  let active = null;
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD, perMessageDeflate: false });
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' blob:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'");
    try {
      const url = new URL(req.url, 'http://localhost');
      if (req.method === 'POST' && url.pathname === '/api/login') {
        if (!sameOrigin(req)) return fail(res, 403, '来源不匹配');
        const ip = req.socket.remoteAddress || '';
        const now = Date.now();
        const attemptsForIp = attempts.get(ip) || [];
        const recent = attemptsForIp.filter(time => now - time < 60000);
        if (recent.length >= 12) return fail(res, 429, '尝试次数过多，请稍后重试');
        recent.push(now); attempts.set(ip, recent);
        // 定期清理过期 IP 记录，避免长期运行无限增长。
        if (attempts.size > 1024) for (const [key, times] of attempts) if (times.every(time => now - time >= 60000)) attempts.delete(key);
        while (attempts.size > 1024) attempts.delete(attempts.keys().next().value);
        let body = '';
        for await (const chunk of req) { body += chunk; if (Buffer.byteLength(body) > 2048) return fail(res, 413, '请求过大'); }
        let supplied; try { supplied = JSON.parse(body).token; } catch { return fail(res, 400, '请求无效'); }
        if (typeof supplied !== 'string' || !crypto.timingSafeEqual(expected, digest(supplied))) return fail(res, 401, '令牌错误');
        attempts.delete(ip);
        for (const [id, expires] of sessions) if (expires <= now) sessions.delete(id);
        if (sessions.size >= 64) return fail(res, 503, '登录会话数量已满');
        const id = crypto.randomBytes(32).toString('hex'); sessions.set(id, now + SESSION_TTL);
        res.setHeader('Set-Cookie', `remote_session=${id}; HttpOnly; SameSite=Strict; Path=/`);
        return json(res, 200, { ok: true });
      }
      if (req.method === 'GET' && assets.has(url.pathname)) {
        const [file, type] = assets.get(url.pathname);
        res.writeHead(200, { 'Content-Type': type });
        return fs.createReadStream(path.join(__dirname, 'public', file)).pipe(res);
      }
      if (!authenticated(req, sessions)) return fail(res, 401, '请先登录');
      if (req.method === 'GET' && url.pathname === '/api/displays') return json(res, 200, { displays: await backend.displays() });
      if (req.method === 'GET' && url.pathname === '/api/monitors') return json(res, 200, { monitors: await backend.monitors(url.searchParams.get('display')) });
      return fail(res, 404, '未找到');
    } catch (error) { if (!res.headersSent) fail(res, 400, error.message); else res.destroy(); }
  });
  server.on('upgrade', (req, socket, head) => {
    let url; try { url = new URL(req.url, 'http://localhost'); } catch { socket.destroy(); return; }
    if (url.pathname !== '/ws' || !sameOrigin(req) || !authenticated(req, sessions) || active) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); socket.destroy(); return;
    }
    wss.handleUpgrade(req, socket, head, ws => { active = ws; wss.emit('connection', ws, req); });
  });
  wss.on('connection', (ws, req) => {
    let capture = null, input = null, monitor = null, generation = 0, ready = false, terminated = false;
    let alive = true;
    ws.on('pong', () => { alive = true; });
    const heartbeat = setInterval(() => {
      if (!alive || !authenticated(req, sessions)) { ws.terminate(); return; }
      alive = false;
      ws.ping();
    }, 10000);
    heartbeat.unref();
    const send = value => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(value)); };
    let stopping = Promise.resolve();
    const stop = () => {
      generation++; ready = false; monitor = null;
      const previousInput = input, previousCapture = capture; input = capture = null;
      stopping = Promise.allSettled([stopping, previousInput?.stop(), previousCapture?.stop()]);
      return stopping;
    };
    const failSession = message => { if (terminated) return; send({ type: 'error', message }); void stop(); };
    ws.on('message', async (data, binary) => {
      if (binary) return failSession('不支持二进制指令');
      let msg; try { msg = JSON.parse(data.toString('utf8')); } catch { return failSession('指令格式错误'); }
      if (!msg || typeof msg !== 'object') return failSession('指令格式错误');
      if (msg.type === 'start') {
        const waiting = stop(); const current = generation;
        try {
          await waiting;
          if (current !== generation || ws.readyState !== WebSocket.OPEN) return;
          backend.validateDisplay(msg.display);
          if (typeof msg.monitor !== 'string' || !['cpu', 'gpu'].includes(msg.encoder) || !Number.isInteger(msg.quality) || msg.quality < 1 || msg.quality > 100 || !Number.isInteger(msg.fps) || msg.fps < 1 || msg.fps > 30) throw new Error('采集参数无效');
          const candidates = await backend.monitors(msg.display);
          if (current !== generation || ws.readyState !== WebSocket.OPEN) return;
          const selected = candidates.find(item => item.name === msg.monitor);
          if (!selected) throw new Error('所选显示器不存在或无法访问');
          monitor = selected;
          const callbacks = { error(message) { if (current === generation) failSession(message); }, ready() { if (current === generation) { ready = true; send({ type: 'input-ready' }); } }, frame(frame) { if (current === generation && ws.readyState === WebSocket.OPEN && ws.bufferedAmount < 1024 * 1024) ws.send(frame, { binary: true }); } };
          input = backend.startInput(msg.display, callbacks);
          capture = backend.startCapture(msg.display, selected, msg.encoder, msg.quality, msg.fps, callbacks);
          send({ type: 'started', display: msg.display, monitor: selected, encoder: msg.encoder });
        } catch (error) { if (current === generation) failSession(error.message); }
        return;
      }
      if (msg.type === 'stop') { await stop(); send({ type: 'stopped' }); return; }
      if (!ready || !input || !monitor) return;
      try {
        let event;
        if (msg.type === 'move' && Number.isFinite(msg.x) && Number.isFinite(msg.y) && msg.x >= 0 && msg.x <= 1 && msg.y >= 0 && msg.y <= 1) {
          event = { type: 'move', x: monitor.x + Math.round(msg.x * (monitor.width - 1)), y: monitor.y + Math.round(msg.y * (monitor.height - 1)) };
        } else if (msg.type === 'key' && typeof msg.code === 'string' && /^[A-Za-z0-9]{1,32}$/.test(msg.code) && typeof msg.down === 'boolean') event = { type: 'key', code: msg.code, down: msg.down };
        else if (msg.type === 'button' && [1, 2, 3].includes(msg.button) && typeof msg.down === 'boolean') event = { type: 'button', button: msg.button, down: msg.down };
        else if (msg.type === 'wheel' && [4, 5, 6, 7].includes(msg.button)) event = { type: 'wheel', button: msg.button };
        else if (msg.type === 'release') event = { type: 'release' };
        if (event) input.send(event);
      } catch (error) { failSession(error.message); }
    });
    ws.on('close', () => { clearInterval(heartbeat); terminated = true; void stop().finally(() => { if (active === ws) active = null; }); });
    ws.on('error', () => { void stop(); });
  });
  server.on('close', () => { if (active) active.terminate(); wss.close(); });
  server.shutdown = () => { for (const client of wss.clients) client.terminate(); server.close(); };
  return server;
}
function authenticated(req, sessions) {
  const cookie = (req.headers.cookie || '').split(';').map(item => item.trim()).find(item => item.startsWith('remote_session='));
  const id = cookie && cookie.slice('remote_session='.length);
  const expires = sessions.get(id);
  if (!expires || expires <= Date.now()) { if (id) sessions.delete(id); return false; }
  return true;
}
function json(res, status, value) { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(value)); }
function fail(res, status, message) { json(res, status, { error: message }); }
if (require.main === module) {
  const host = process.env.AASC_REMOTE_HOST || '0.0.0.0';
  const port = Number(process.env.AASC_REMOTE_PORT || '26800');
  try {
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('端口必须为 1–65535');
    system.configureAuthorities(process.env.AASC_XAUTHORITY_MAP);
    const server = createServer({ token: process.env.AASC_REMOTE_TOKEN });
    server.on('error', error => { console.error(`启动失败：${error.message}`); process.exitCode = 1; });
    server.listen(port, host, () => console.log(`远程桌面监听 http://${host}:${port}；请在可信网络或 TLS 代理中使用`));
    const shutdown = () => server.shutdown();
    process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { createServer };
