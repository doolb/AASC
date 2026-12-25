'use strict';

const crypto = require('node:crypto');
const { formatBindUri } = require('./auth-accounts.cjs');
const { renderQrSvg, renderQrGrid } = require('./qr-terminal.cjs');

// 纯内存设备加入申请单存储：供浏览器链接或新桌面端生成审批二维码，由已绑定手机 APK 经 mTLS 审批签发一次性绑定令牌。
function normalizeDeviceName(raw) {
  const cleaned = String(raw ?? '').trim().replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 48);
  return cleaned.length > 0 ? cleaned : 'NewDevice';
}

function normalizeRole(raw) {
  const role = String(raw ?? 'controller').trim().toLowerCase();
  if (role !== 'controller' && role !== 'host') throw new Error('invalid_role');
  return role;
}

function formatApproveUri({ relay, req, role, name }) {
  const params = new URLSearchParams();
  params.set('relay', relay);
  params.set('req', req);
  if (role !== 'controller') params.set('role', role);
  // 控制 QR 载荷在版本 1–10 容限内，二维码展示名截取至 24 字符；严禁在二维码内附带 4 位确认码。
  params.set('name', name.slice(0, 24));
  return `aasc-approve://v1?${params.toString()}`;
}

class JoinRequestStore {
  constructor(clock = () => Date.now(), maxEntries = 256) {
    this.clock = clock;
    this.maxEntries = maxEntries;
    this.entries = new Map();
    this.createRate = new Map();
    this.pollRate = new Map();
  }

  sweep(now = this.clock()) {
    for (const [id, entry] of this.entries) {
      if (now >= entry.expiresAt) this.entries.delete(id);
    }
    for (const bucket of [this.createRate, this.pollRate]) {
      for (const [ip, rec] of bucket) {
        if (now >= rec.resetAt) bucket.delete(ip);
      }
    }
  }

  hitRate(bucket, ip, limit, windowMs, now) {
    const key = String(ip || 'unknown');
    if (bucket.size > 1024 && !bucket.has(key)) {
      for (const [k, v] of bucket) { if (now >= v.resetAt) bucket.delete(k); }
      if (bucket.size > 1024) throw new Error('rate_limited');
    }
    const existing = bucket.get(key);
    if (!existing || now >= existing.resetAt) {
      bucket.set(key, { count: 1, resetAt: now + windowMs });
      return;
    }
    if (existing.count >= limit) throw new Error('rate_limited');
    existing.count++;
  }

  create({ role, name, clientIp, relayUrl, pin = 'ca', stun = '' }) {
    const now = this.clock();
    this.sweep(now);
    this.hitRate(this.createRate, clientIp, 10, 60_000, now);
    // 满额时按 LRU 淘汰最老未审批 pending 项，避免匿名刷接口阻塞正常用户；绝不淘汰已 approved 待取回项。
    if (this.entries.size >= this.maxEntries) {
      let evicted = false;
      for (const [id, item] of this.entries) {
        if (item.status === 'pending') {
          this.entries.delete(id);
          evicted = true;
          break;
        }
      }
      if (!evicted) throw new Error('rate_limited');
    }
    const cleanRole = normalizeRole(role);
    const cleanName = normalizeDeviceName(name);
    const requestId = crypto.randomBytes(16).toString('hex');
    const pollSecret = crypto.randomBytes(24).toString('base64url');
    const code = String(crypto.randomInt(0, 10000)).padStart(4, '0');
    const expiresAt = now + 180_000;
    const approveUri = formatApproveUri({ relay: relayUrl, req: requestId, role: cleanRole, name: cleanName });
    const entry = {
      requestId,
      pollSecret,
      code,
      role: cleanRole,
      name: cleanName,
      relayUrl,
      pin,
      stun,
      status: 'pending',
      attempts: 0,
      expiresAt,
      account: null,
      bindUri: null
    };
    this.entries.set(requestId, entry);
    return {
      requestId,
      pollSecret,
      code,
      role: cleanRole,
      name: cleanName,
      expiresAt,
      ttlSeconds: 180,
      approveUri,
      approveQrSvg: renderQrSvg(approveUri),
      approveQrGrid: renderQrGrid(approveUri)
    };
  }

  async approve({ requestId, code, account, issueEnrollToken }) {
    const now = this.clock();
    this.sweep(now);
    if (typeof requestId !== 'string' || !/^[0-9a-f]{32}$/.test(requestId)) {
      throw new Error('join_not_found');
    }
    if (typeof code !== 'string' || !/^\d{4}$/.test(code)) {
      throw new Error('join_code_mismatch');
    }
    const entry = this.entries.get(requestId);
    if (!entry || entry.status !== 'pending' || now >= entry.expiresAt) {
      if (entry && now >= entry.expiresAt) this.entries.delete(requestId);
      throw new Error('join_not_found');
    }
    const expected = Buffer.from(entry.code, 'ascii');
    const supplied = Buffer.from(code, 'ascii');
    if (expected.length !== supplied.length || !crypto.timingSafeEqual(expected, supplied)) {
      entry.attempts++;
      if (entry.attempts >= 3) this.entries.delete(requestId);
      throw new Error('join_code_mismatch');
    }
    const issued = await issueEnrollToken({ account, role: entry.role, ttlSeconds: 300 });
    const bindUri = formatBindUri({
      relay: entry.relayUrl,
      pin: entry.pin,
      stun: entry.stun,
      token: issued.token,
      role: entry.role
    });
    entry.status = 'approved';
    entry.account = account;
    entry.bindUri = bindUri;
    entry.expiresAt = Math.min(entry.expiresAt, now + 120_000);
    return {
      approved: true,
      account,
      role: entry.role,
      name: entry.name
    };
  }

  status({ requestId, pollSecret, clientIp }) {
    const now = this.clock();
    this.sweep(now);
    this.hitRate(this.pollRate, clientIp, 60, 60_000, now);
    if (typeof requestId !== 'string' || !/^[0-9a-f]{32}$/.test(requestId) ||
        typeof pollSecret !== 'string' || pollSecret.length < 16 || pollSecret.length > 128) {
      throw new Error('invalid_message');
    }
    const entry = this.entries.get(requestId);
    if (!entry || now >= entry.expiresAt) {
      if (entry) this.entries.delete(requestId);
      return { status: 'expired' };
    }
    const a = Buffer.from(entry.pollSecret, 'utf8');
    const b = Buffer.from(pollSecret, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      throw new Error('unauthorized');
    }
    if (entry.status === 'pending') {
      return {
        status: 'pending',
        expiresAt: entry.expiresAt,
        remainingSeconds: Math.max(0, Math.ceil((entry.expiresAt - now) / 1000))
      };
    }
    // 审批通过后单次取回即销毁申请单，防止重复读取一次性绑定码。
    this.entries.delete(requestId);
    return {
      status: 'approved',
      account: entry.account,
      role: entry.role,
      name: entry.name,
      bindUri: entry.bindUri,
      bindQrSvg: renderQrSvg(entry.bindUri),
      bindQrGrid: renderQrGrid(entry.bindUri)
    };
  }
}

function renderJoinPageHtml(basePath) {
  const prefix = basePath || '';
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>加入公网 Relay · 手机扫码审批</title>
<style>
  *{box-sizing:border-box}
  body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Microsoft YaHei UI","Segoe UI",sans-serif;background:#f0f4f7;color:#18243b;padding:24px 16px}
  .card{max-width:520px;margin:0 auto 16px;background:#fff;border-radius:16px;padding:24px;box-shadow:0 4px 20px rgba(24,36,59,.06)}
  h1{margin:0 0 8px;font-size:22px}
  p.sub{margin:0 0 18px;color:#66758c;font-size:13px;line-height:1.5}
  label{display:block;font-size:13px;font-weight:600;margin:12px 0 6px}
  input,select,textarea{width:100%;padding:10px 12px;border:1px solid #dce3ec;border-radius:10px;font-size:14px;color:#18243b;background:#fff}
  button{margin-top:14px;width:100%;padding:12px;border:0;border-radius:10px;background:#3a7bfc;color:#fff;font-size:15px;font-weight:600;cursor:pointer}
  button:disabled{opacity:.5;cursor:not-allowed}
  button.secondary{background:#e8f2ff;color:#1f57c3}
  .qr{width:240px;height:240px;margin:16px auto;padding:8px;border:1px solid #e2e8f0;border-radius:12px;background:#fff}
  .qr svg{width:100%;height:100%;display:block}
  .code{font-size:32px;font-weight:700;letter-spacing:8px;text-align:center;color:#3a7bfc;margin:8px 0}
  .status{text-align:center;font-size:13px;color:#66758c;margin-top:8px}
  .ok{color:#0f7b3e;font-weight:600}
  .err{color:#c62828;font-weight:600}
  .hidden{display:none}
  textarea{min-height:74px;font-family:Consolas,monospace;font-size:12px}
</style>
</head>
<body>
<div class="card">
  <h1>新设备加入公网 Relay</h1>
  <p class="sub">使用已绑定的手机 APK（「连接公网」→「扫码批准新设备加入」）扫码确认，即可生成单次 5 分钟绑定码，无需登录服务器终端。</p>
  <div id="formBox">
    <label for="role">新设备角色</label>
    <select id="role">
      <option value="controller">控制端（Windows WPF / 另一台手机）</option>
      <option value="host">宿主机（被控电脑 Streamer）</option>
    </select>
    <label for="name">设备名称（用于手机审批确认）</label>
    <input id="name" maxlength="48" placeholder="例如：公司电脑 / 家里台式机">
    <button id="createBtn">生成手机审批二维码</button>
  </div>
  <div id="pendingBox" class="hidden">
    <div id="approveQr" class="qr"></div>
    <div class="status">请在已绑定手机扫码后输入下方 4 位确认码：</div>
    <div id="confirmCode" class="code">----</div>
    <div id="pendingStatus" class="status">等待手机扫码批准…</div>
    <button id="restartBtn" class="secondary">重新生成申请</button>
  </div>
  <div id="approvedBox" class="hidden">
    <div id="approvedTip" class="status ok">已获手机批准！</div>
    <div id="bindQr" class="qr"></div>
    <label for="bindUriText">一次性绑定码（5 分钟有效，用过即毁）</label>
    <textarea id="bindUriText" readonly></textarea>
    <button id="copyUriBtn">复制绑定码（粘贴到客户端）</button>
    <div id="hostCmdBox" class="hidden">
      <label for="hostCmdText">宿主机一键入网命令</label>
      <textarea id="hostCmdText" readonly></textarea>
      <button id="copyHostBtn" class="secondary">复制宿主机入网命令</button>
    </div>
    <button id="newReqBtn" class="secondary">继续添加其他设备</button>
  </div>
  <div id="errorText" class="status err"></div>
</div>
<script>
(() => {
  const BASE = ${JSON.stringify(prefix)};
  const $ = id => document.getElementById(id);
  let timer = null;
  function stopPoll() { if (timer) { clearInterval(timer); timer = null; } }
  function show(id) {
    ['formBox', 'pendingBox', 'approvedBox'].forEach(k => $(k).classList.toggle('hidden', k !== id));
  }
  async function postJson(path, body) {
    const res = await fetch(BASE + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
    return data;
  }
  async function copyText(el, btn, okLabel) {
    try { await navigator.clipboard.writeText(el.value); }
    catch { el.select(); document.execCommand('copy'); }
    const old = btn.textContent; btn.textContent = okLabel;
    setTimeout(() => { btn.textContent = old; }, 1600);
  }
  $('createBtn').onclick = async () => {
    $('errorText').textContent = '';
    $('createBtn').disabled = true;
    stopPoll();
    try {
      const role = $('role').value;
      const name = $('name').value.trim() || (role === 'host' ? 'HostPC' : 'ClientDevice');
      const data = await postJson('/join/create', { role, name });
      $('approveQr').innerHTML = data.approveQrSvg;
      $('confirmCode').textContent = data.code;
      $('pendingStatus').textContent = '等待手机扫码批准（剩余 ' + data.ttlSeconds + ' 秒）…';
      show('pendingBox');
      timer = setInterval(async () => {
        try {
          const st = await postJson('/join/status', { requestId: data.requestId, pollSecret: data.pollSecret });
          if (st.status === 'pending') {
            $('pendingStatus').textContent = '等待手机扫码批准（剩余 ' + st.remainingSeconds + ' 秒）…';
          } else if (st.status === 'approved') {
            stopPoll();
            $('approvedTip').textContent = '已由账号 ' + st.account + ' 批准（角色：' + st.role + '）';
            $('bindQr').innerHTML = st.bindQrSvg;
            $('bindUriText').value = st.bindUri;
            const isHost = st.role === 'host';
            $('hostCmdBox').classList.toggle('hidden', !isHost);
            if (isHost) $('hostCmdText').value = 'BrowserMedia.exe --setup-relay --bind-uri "' + st.bindUri + '"';
            show('approvedBox');
          } else {
            stopPoll();
            $('errorText').textContent = '申请已过期，请重新生成。';
            show('formBox');
          }
        } catch (err) {
          stopPoll();
          $('errorText').textContent = '查询状态失败：' + err.message;
        }
      }, 2000);
    } catch (err) {
      $('errorText').textContent = '创建申请失败：' + err.message;
    } finally {
      $('createBtn').disabled = false;
    }
  };
  $('restartBtn').onclick = $('newReqBtn').onclick = () => { stopPoll(); $('errorText').textContent = ''; show('formBox'); };
  $('copyUriBtn').onclick = () => copyText($('bindUriText'), $('copyUriBtn'), '已复制绑定码');
  $('copyHostBtn').onclick = () => copyText($('hostCmdText'), $('copyHostBtn'), '已复制宿主命令');
})();
</script>
</body>
</html>`;
}

module.exports = { JoinRequestStore, formatApproveUri, renderJoinPageHtml };
